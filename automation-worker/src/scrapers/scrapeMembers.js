import fs from "node:fs/promises";
import path from "node:path";
import { redis } from "../lib/redis.js";
import log from "../lib/logger.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { normalizeWebsiteUrl } from "../lib/urls.js";
import {
    PEOPLE_SELECT_LIMIT,
    PEOPLE_EMAIL_TARGET,
    PEOPLE_SMALL_COMPANY,
    PEOPLE_POOL_LARGE,
    PEOPLE_POOL_SMALL,
    PEOPLE_MAX_LOAD_MORE,
    PEOPLE_LIST_WAIT,
    PEOPLE_PROFILE_TEXT_LIMIT,
    PEOPLE_CACHE_TTL,
    PEOPLE_MAX_PORTFOLIO_CRAWLS
} from "../lib/config.js";
import { selectPeopleWithAI, analyzeProfileWithAI } from "../services/ai.service.js";
import { scrapePageContent } from "./pageScraper.js";
import Job from "../models/job.model.js";
import EmailOutreach from "../models/emailoutreach.model.js";
import SocialOutreach from "../models/socialoutreach.model.js";

const DEBUG_DIRECTORY = path.resolve(process.cwd(), "scraping-results", "debug");

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const humanDelay = (min = 1800, max = 4000) => sleep(min + Math.random() * (max - min));
const clip = (text, limit) => (text || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit) || null;

const GITHUB_RE = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/?$/i;
const isLinkedIn = (href) => /(^|\.)linkedin\.com$/i.test(new URL(href).hostname);

// COMPANY COUNTS

const getCompanySlug = (linkedinUrl) => {
    const parts = new URL(linkedinUrl).pathname.split("/").filter(Boolean);
    const companyIndex = parts.indexOf("company");
    if (companyIndex === -1 || !parts[companyIndex + 1]) throw new Error("Invalid LinkedIn company URL");
    return parts[companyIndex + 1];
};

const classifyCompanySize = (employeeCount) => {
    if (typeof employeeCount !== "number" || !Number.isInteger(employeeCount) || employeeCount < 0) {
        return "unknown";
    }
    return employeeCount < PEOPLE_SMALL_COMPANY ? "small" : "large";
};

const readCounts = async (page) => {
    const heading = page.locator("h2.inWqjKclPTpBYRSVokvIoeDxaSOcvTLdKwJpc").first();
    const appeared = await heading
        .waitFor({ state: "visible", timeout: 15000 })
        .then(() => true)
        .catch(() => false);

    const countText = appeared
        ? await heading.innerText({ timeout: 5000 }).catch(() => null)
        : null;

    const match = countText?.match(/([\d,]+)\s+associated members?/i);
    const parsed = match ? Number.parseInt(match[1].replace(/,/g, ""), 10) : null;
    const employeeCount = Number.isInteger(parsed) ? parsed : null;
    const companySize = classifyCompanySize(employeeCount);

    return {
        employeeCount,
        companySize,
        employeeEstimate: employeeCount
    };
};

// Dumps the raw page so a failed scrape can be inspected after the fact.
const saveDebugHtml = async (page, name) => {
    try {
        await fs.mkdir(DEBUG_DIRECTORY, { recursive: true });
        const filePath = path.join(DEBUG_DIRECTORY, `${name}-${Date.now()}.html`);
        await fs.writeFile(filePath, await page.content(), "utf8");
        log("MEMBERS DEBUG", "Page HTML saved", { filePath });
    } catch (error) {
        log("MEMBERS DEBUG ERROR", "Could not save page HTML", { error: error.message });
    }
};

// PEOPLE LIST — cards have no ids and obfuscated classes, so we key on /in/ links
// and use the position in the (append-only) list as the index.

const extractCards = (page) => page.evaluate(() => {
    const seen = new Set();
    const cards = [];

    for (const anchor of document.querySelectorAll('a[href*="/in/"]')) {
        let url;
        try {
            const parsed = new URL(anchor.href);
            url = `${parsed.origin}${parsed.pathname}`.replace(/\/$/, "");
        } catch { continue; }

        if (!/\/in\/[^/]+$/.test(url) || seen.has(url)) continue;

        const card = anchor.closest("li") || anchor.parentElement?.parentElement;
        if (!card) continue;

        const lines = card.innerText.split("\n").map(l => l.trim()).filter(Boolean);
        if (!lines.length) continue;

        const degreeIdx = lines.findIndex(l => /degree connection/i.test(l));
        const degreeMatch = lines.join(" ").match(/\b(1st|2nd|3rd)\b/i);

        seen.add(url);
        cards.push({
            url,
            name: lines[0],
            degree: degreeMatch ? Number(degreeMatch[1][0]) : null,
            headline: (degreeIdx >= 0 ? lines[degreeIdx + 1] : lines[1]) || "",
            mutuals: lines.find(l => /mutual connection|followers/i.test(l)) || null,
            action: lines.find(l => /^(Connect|Message|Follow|Pending)$/i.test(l)) || null
        });
    }

    return cards.map((card, index) => ({ index, ...card }));
});

const loadMore = async (page) => {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(600);

    const button = page.locator('button:has-text("Show more results")').first();
    if (!(await button.count()) || !(await button.isVisible().catch(() => false))) return false;

    await button.scrollIntoViewIfNeeded().catch(() => {});
    await button.click();
    await page.waitForTimeout(PEOPLE_LIST_WAIT);
    return true;
};

const collectPeople = async (page, employeeCount) => {
    const companySize = classifyCompanySize(employeeCount);
    const isUnknownCount = companySize === "unknown";
    const isSmall = companySize === "small";
    const target = isUnknownCount
        ? PEOPLE_POOL_SMALL
        : (isSmall ? PEOPLE_POOL_SMALL : PEOPLE_POOL_LARGE);

    if (isUnknownCount) {
        log("MEMBERS", "Associated member count unavailable; using explicit fallback pool target", {
            employeeCount,
            companySize,
            fallbackPoolTarget: target,
            threshold: PEOPLE_SMALL_COMPANY
        });
    }

    let cards = await extractCards(page);
    let clicks = 0;

    while (cards.length < target && clicks < PEOPLE_MAX_LOAD_MORE) {
        if (!(await loadMore(page))) break;
        clicks++;

        const next = await extractCards(page);
        const grew = next.length > cards.length;
        cards = next;
        if (!grew) break;
    }

    const pool = cards.slice(0, target);

    log("MEMBERS", "People collected", {
        employeeCount,
        companySize,
        isSmall: isUnknownCount ? null : isSmall,
        target,
        extracted: cards.length,
        pool: pool.length,
        clicks
    });

    return { pool, extractedCount: cards.length };
};

// PROFILE PAGE

const closeOverlays = async (page) => {
    for (const selector of ['button[aria-label="Dismiss"]', 'button[aria-label*="Close your conversation"]', 'button[aria-label="Close"]']) {
        const el = page.locator(selector).first();
        if (await el.isVisible().catch(() => false)) await el.click().catch(() => {});
    }
    await page.keyboard.press("Escape").catch(() => {});
};

const scrapeProfile = async (page, person) => {
    await page.goto(person.url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2000);

    const about = await page.locator('[data-testid="expandable-text-box"]').first()
        .innerText({ timeout: 3000 }).catch(() => null);
    const activity = await page.locator('section:has(h2:has-text("Activity"))').first()
        .innerText({ timeout: 3000 }).catch(() => null);

    return {
        about: clip(about, PEOPLE_PROFILE_TEXT_LIMIT),
        activity: clip(activity, 800)
    };
};

// Clicks Message on the profile top card. Premium upsell overlay = not messageable
// on a free account; no overlay = messageable. Nothing is ever typed or sent.
const checkCanMessage = async (page, person) => {
    const firstName = person.name.split(" ")[0].toLowerCase();
    const buttons = page.locator("main").locator("button, a").filter({ hasText: /^\s*Message\s*$/ });
    const count = Math.min(await buttons.count(), 6);

    if (!count) return { canMessage: false, reason: "no_message_button" };

    // The right-hand "more profiles" cards also have Message buttons; prefer the one labelled with this person's name.
    let target = buttons.first();
    for (let i = 0; i < count; i++) {
        const label = ((await buttons.nth(i).getAttribute("aria-label").catch(() => "")) || "").toLowerCase();
        if (label.includes(firstName)) { target = buttons.nth(i); break; }
    }

    await target.click({ timeout: 5000, noWaitAfter: true }).catch(() => {});
    await page.waitForTimeout(1500);

    // Rule: a blocking overlay that needs closing means you can't message for
    // free. The message composer itself is fine — that's success.
    let blocked = false;
    const dialogs = page.locator('[role="dialog"], [role="alertdialog"], .artdeco-modal');
    const dialogCount = Math.min(await dialogs.count().catch(() => 0), 6);

    for (let i = 0; i < dialogCount; i++) {
        const dialog = dialogs.nth(i);
        if (!(await dialog.isVisible().catch(() => false))) continue;

        const hasComposer = await dialog.locator('.msg-form, [contenteditable="true"], textarea').count().catch(() => 0);
        if (hasComposer) continue;

        blocked = true;
        break;
    }

    await closeOverlays(page);

    return { canMessage: !blocked, reason: blocked ? "overlay_blocked" : "ok" };
};

const scrapeContactInfo = async (page, person) => {
    await page.goto(`${person.url}/overlay/contact-info/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1800);

    const dialog = page.locator('[role="dialog"], .artdeco-modal').first();
    const text = await dialog.innerText({ timeout: 4000 }).catch(() => "");
    const anchors = await dialog.locator("a[href]")
        .evaluateAll(els => els.map(a => a.href)).catch(() => []);

    await closeOverlays(page);
    return { text: clip(text, 1500), anchors };
};

// GITHUB — scraped through the browser like any other site; bio, email and
// links are all in the profile HTML.

const scrapeGithubProfile = async (page, url) => {
    try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(2000);

        const data = await scrapePageContent(page, url);

        return {
            url: data.url,
            title: data.title,
            text: clip(data.text, 8000),
            emailCandidates: data.emailCandidates,
            links: data.links.map(link => link.href)
        };
    } catch (error) {
        log("MEMBERS ERROR", "GitHub scrape failed", { url, error: error.message });
        return null;
    }
};

const collectLinks = (contact) => {
    const links = new Set();
    const add = (raw) => {
        const url = normalizeWebsiteUrl(raw);
        if (!url) return;
        try { if (!isLinkedIn(url)) links.add(url); } catch { /* ignore bad url */ }
    };

    for (const href of contact.anchors) {
        if (href.startsWith("mailto:")) continue;
        add(href);
    }

    return [...links];
};

// Personal sites worth one visit: not LinkedIn/socials (low email value),
// not github.com profile roots handled separately, not assets.
const SKIP_FILE_EXT = /\.(pdf|png|jpe?g|gif|svg|webp|zip|rar|docx?|xlsx?|pptx?|mp4|mp3|css|js|xml)$/i;
const SKIP_HOSTS = /(^|\.)(linkedin\.com|github\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|youtube\.com|leetcode\.com|neetcode\.io|medium\.com|substack\.com)$/i;

const isVisitableSite = (url) => {
    try {
        const parsed = new URL(url);
        if (SKIP_HOSTS.test(parsed.hostname.toLowerCase())) return false;
        return !SKIP_FILE_EXT.test(parsed.pathname);
    } catch {
        return false;
    }
};

const rootHost = (url) => {
    try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); }
    catch { return null; }
};

const isSameSite = (a, b) => {
    const ra = rootHost(a);
    const rb = rootHost(b);
    return Boolean(ra && rb && (ra === rb || ra.endsWith(`.${rb}`) || rb.endsWith(`.${ra}`)));
};

// Visits one external page once and returns trimmed content for the AI.
const scrapePersonSite = async (page, url) => {
    try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(2000);

        const data = await scrapePageContent(page, url);

        return {
            url: data.url,
            title: data.title,
            text: clip(data.text, 8000),
            emailCandidates: data.emailCandidates,
            links: data.links.map(link => link.href)
        };
    } catch (error) {
        log("MEMBERS ERROR", "Personal site scrape failed", { url, error: error.message });
        return null;
    }
};

// REDIS — company page state kept briefly so a retry does not re-scrape or re-ask the AI

const cacheKey = (slug) => `outreach:company-people:${slug}`;

const loadCache = async (slug) => {
    try {
        const raw = await redis.get(cacheKey(slug));
        return raw ? JSON.parse(raw) : null;
    } catch { return null; }
};

const saveCache = async (slug, state) => {
    try { await redis.set(cacheKey(slug), JSON.stringify(state), "EX", PEOPLE_CACHE_TTL); }
    catch (error) { log("MEMBERS ERROR", "Redis cache write failed", { error: error.message }); }
};

// Saves discovered people and their emails so outreach can run later.
// Not called yet — kept ready for when we wire up persistence.
const persistOutreach = async (result, people, companyName) => {
    try {
        const job = result.jobUrl ? await Job.findOne({ link: result.jobUrl }).select("_id") : null;
        const jobId = job?._id || null;

        for (const person of people) {
            await SocialOutreach.updateOne(
                { platform: "linkedin", username: person.username },
                {
                    $set: {
                        platform: "linkedin",
                        username: person.username,
                        name: person.name,
                        headline: person.headline,
                        canMessage: person.canMessage,
                        purpose: person.purpose,
                        isFounder: person.isFounder,
                        angle: person.angle,
                        company: companyName,
                        jobId
                    }
                },
                { upsert: true }
            );

            for (const email of person.emails) {
                await EmailOutreach.updateOne(
                    { email: email.email },
                    {
                        $set: {
                            email: email.email,
                            name: person.name,
                            purpose: email.purpose ?? person.purpose,
                            isFounder: Boolean(email.isFounder) || person.isFounder,
                            angle: email.angle ?? person.angle,
                            company: companyName,
                            jobId
                        }
                    },
                    { upsert: true }
                );
            }
        }

        log("MEMBERS", "Outreach data saved", {
            company: companyName,
            people: people.length,
            emails: people.reduce((total, p) => total + p.emails.length, 0)
        });
    } catch (error) {
        log("MEMBERS ERROR", "Outreach persistence failed", { error: error.message });
    }
};

// MAIN

export async function scrapeAssociatedMembers(page, result, linkedinUrl) {
    const slug = getCompanySlug(linkedinUrl);
    const peopleUrl = `https://www.linkedin.com/company/${slug}/people/`;
    const companyName = result.data?.company || slug;
    const jobData = result.data || {};

    let state = await loadCache(slug);

    if (!state) {
        await page.goto(peopleUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(2000);

        const counts = await readCounts(page);

        if (counts.employeeCount === null) {
            const currentUrl = page.url();
            const pageTitle = await page.title().catch(() => null);
            const bodyText = await page.locator("body").innerText().catch(() => "");
            log("MEMBERS DEBUG", "Associated member count not found on people page", {
                company: companyName,
                url: currentUrl,
                title: pageTitle,
                bodySample: clip(bodyText, 1000)
            });
            await saveDebugHtml(page, `${slug}-people`);
        } else {
            log("MEMBERS", "Associated member count extracted", {
                company: companyName,
                url: page.url(),
                employeeCount: counts.employeeCount,
                companySize: counts.companySize,
                threshold: PEOPLE_SMALL_COMPANY
            });
        }

        const { pool, extractedCount } = await collectPeople(page, counts.employeeEstimate);

        const candidates = pool.map(({ index, name, degree, headline, mutuals }) => ({
            index,
            name,
            degree,
            headline: (headline || "").slice(0, 200),
            mutuals
        }));

        let rawPicks = [];
        let aiSelectionError = null;

        if (candidates.length) {
            try {
                const response = await selectPeopleWithAI({
                    candidates,
                    companyName,
                    jobData,
                    limit: PEOPLE_SELECT_LIMIT
                });

                if (!Array.isArray(response)) {
                    aiSelectionError = "selectPeopleWithAI returned a non-array response";
                    log("MEMBERS ERROR", "Malformed AI people selection response", {
                        company: companyName,
                        responseType: typeof response
                    });
                } else {
                    rawPicks = response;
                }
            } catch (error) {
                aiSelectionError = error.message;
                log("MEMBERS ERROR", "AI people selection failed", {
                    company: companyName,
                    error: error.message
                });
            }
        }

        const poolByIndex = new Map(pool.map(person => [person.index, person]));
        const seenSelectedUrls = new Set();
        const invalidPicks = [];
        const selected = [];

        for (const pick of rawPicks) {
            if (!pick || typeof pick !== "object" || !Number.isInteger(pick.index)) {
                invalidPicks.push(pick);
                continue;
            }

            const matchedPerson = poolByIndex.get(pick.index);
            if (!matchedPerson || seenSelectedUrls.has(matchedPerson.url)) {
                invalidPicks.push(pick);
                continue;
            }

            if (selected.length >= PEOPLE_SELECT_LIMIT) break;

            seenSelectedUrls.add(matchedPerson.url);
            selected.push({
                ...matchedPerson,
                category: typeof pick.category === "string" && pick.category.trim() ? pick.category.trim() : "other",
                reason: typeof pick.reason === "string" ? pick.reason : null
            });
        }

        if (invalidPicks.length) {
            log("MEMBERS ERROR", "Ignored invalid AI selection entries", {
                company: companyName,
                invalidCount: invalidPicks.length,
                invalidPicks
            });
        }

        log("MEMBERS", "Selection summary", {
            company: companyName,
            extracted: extractedCount,
            pool: pool.length,
            candidates: candidates.length,
            aiPicksReturned: rawPicks.length,
            selected: selected.length,
            aiSelectionError,
            selectedNames: selected.map(p => p.name)
        });

        state = { ...counts, peopleUrl, pool, selected, done: {}, savedAt: new Date().toISOString() };
        await saveCache(slug, state);
    }

    const cachedPool = Array.isArray(state.pool) ? state.pool : [];
    const cachedSelected = Array.isArray(state.selected) ? state.selected : [];
    if (!state.done || typeof state.done !== "object") state.done = {};

    result.peopleUrl = peopleUrl;
    result.employeeCount = state.employeeCount ?? null;
    result.companySize = state.companySize || classifyCompanySize(result.employeeCount);

    // If the AI picks don't yield enough emails, keep going through the rest of
    // the pool until the email target is hit.
    const selectedUrls = new Set(cachedSelected.map(p => p.url));
    const fallbackTargets = cachedPool
        .filter(p => !selectedUrls.has(p.url))
        .slice(0, PEOPLE_SELECT_LIMIT)
        .map(p => ({ ...p, category: "other", reason: null }));

    const seenTargetUrls = new Set();
    const targets = [...cachedSelected, ...fallbackTargets].filter(p => {
        if (!p?.url || seenTargetUrls.has(p.url)) return false;
        seenTargetUrls.add(p.url);
        return true;
    });

    log("MEMBERS", "Targets queued for profile processing", {
        company: companyName,
        pool: cachedPool.length,
        selected: cachedSelected.length,
        fallback: fallbackTargets.length,
        totalTargets: targets.length,
        emailTarget: PEOPLE_EMAIL_TARGET
    });

    const people = [];
    let emailPeople = Object.values(state.done).filter(p => Array.isArray(p?.emails) && p.emails.length).length;
    let portfolioCrawls = 0;

    for (const person of targets) {
        const isExtra = !selectedUrls.has(person.url);
        if (isExtra && emailPeople >= PEOPLE_EMAIL_TARGET) break;

        if (state.done[person.url]) { people.push(state.done[person.url]); continue; }

        const entry = {
            index: person.index,
            url: person.url,
            username: new URL(person.url).pathname.split("/").filter(Boolean).pop(),
            name: person.name,
            headline: person.headline,
            degree: person.degree,
            category: person.category,
            purpose: person.category,
            angle: person.reason,
            isFounder: person.category === "founder",
            canMessage: false,
            messageCheck: null,
            emails: [],
            github: null,
            portfolio: null
        };

        try {
            const profile = await scrapeProfile(page, person);
            const contact = await scrapeContactInfo(page, person);
            const message = await checkCanMessage(page, person);
            entry.canMessage = message.canMessage;
            entry.messageCheck = message.reason;

            // GitHub link from the contact overlay → scrape the profile page itself.
            // No link, no github — never guessed.
            const githubUrl = contact.anchors.find(href => GITHUB_RE.test(href)) || null;
            const github = githubUrl ? await scrapeGithubProfile(page, githubUrl) : null;

            const gathered = {
                profile,
                contact,
                github,
                links: [...new Set([
                    ...collectLinks(contact),
                    ...(githubUrl ? [githubUrl] : []),
                    ...(github?.links || [])
                ].filter(Boolean))],
                websites: []
            };

            const applyAnalysis = (analysis) => {
                if (!analysis) return;
                entry.purpose = analysis.purpose || entry.purpose;
                entry.angle = analysis.angle || entry.angle;
                entry.isFounder = analysis.isFounder || entry.isFounder;
                entry.github = analysis.github || entry.github;
                entry.portfolio = analysis.portfolio || entry.portfolio;
                entry.emails = normalizeEmailEntries([
                    ...entry.emails,
                    ...(Array.isArray(analysis.emails) ? analysis.emails : []).map(e => ({ ...e, source: "profile" }))
                ]);
            };

            applyAnalysis(await analyzeProfileWithAI({ person, ...gathered, jobData, companyName }));

            // One bounded pass over the person's own sites: portfolio first, then other
            // personal links plus same-domain links found on them (e.g. /contact).
            // Each page is visited once — no continuous crawling.
            if (!entry.emails.length && emailPeople < PEOPLE_EMAIL_TARGET && portfolioCrawls < PEOPLE_MAX_PORTFOLIO_CRAWLS) {
                const visited = new Set();
                const queue = [...new Set([entry.portfolio, ...gathered.links])]
                    .filter(url => url && isVisitableSite(url))
                    .slice(0, PEOPLE_MAX_PORTFOLIO_CRAWLS);

                while (queue.length && portfolioCrawls < PEOPLE_MAX_PORTFOLIO_CRAWLS) {
                    const siteUrl = queue.shift();
                    if (visited.has(siteUrl)) continue;
                    visited.add(siteUrl);
                    portfolioCrawls++;

                    log("MEMBERS", "Checking personal site", { person: person.name, url: siteUrl });

                    const site = await scrapePersonSite(page, siteUrl);
                    if (!site) continue;

                    gathered.websites.push({
                        url: site.url,
                        title: site.title,
                        text: site.text,
                        emailCandidates: site.emailCandidates
                    });

                    for (const href of site.links) {
                        if (queue.length >= PEOPLE_MAX_PORTFOLIO_CRAWLS) break;
                        const normalized = normalizeWebsiteUrl(href);
                        if (normalized && isSameSite(normalized, site.url) && !visited.has(normalized) && !queue.includes(normalized)) {
                            queue.push(normalized);
                        }
                    }
                }

                if (gathered.websites.length) {
                    applyAnalysis(await analyzeProfileWithAI({ person, ...gathered, jobData, companyName }));
                }
            }

            if (entry.emails.length) emailPeople++;
        } catch (error) {
            log("MEMBERS ERROR", "Profile processing failed", { person: person.name, error: error.message });
            await closeOverlays(page);
        }

        state.done[person.url] = entry;
        people.push(entry);
        await saveCache(slug, state);

        log("MEMBERS", "Person processed", {
            name: entry.name,
            source: isExtra ? "fallback" : "selected",
            category: entry.category,
            canMessage: entry.canMessage,
            emails: entry.emails.length
        });

        // Back to the company people list before moving to the next person.
        await page.goto(peopleUrl, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
        await page.waitForTimeout(1000);

        await humanDelay();
    }

    result.people = people;
    result.socialOutreach = people.map(p => ({
        platform: "linkedin",
        username: p.username,
        purpose: p.purpose,
        isFounder: p.isFounder,
        angle: p.angle,
        company: companyName,
        canMessage: p.canMessage
    }));

    if (result.data) {
        const peopleEmails = people.flatMap(p => p.emails);
        result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...peopleEmails]);
    }

    log("MEMBERS", "Members scraping completed", {
        company: companyName,
        listed: people.length,
        messageable: people.filter(p => p.canMessage).length,
        withEmail: people.filter(p => p.emails.length).length
    });

    return result;
}