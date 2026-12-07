// Orchestrates LinkedIn company member discovery, AI target selection, and contact extraction.
import { PEOPLE_SELECT_LIMIT, PEOPLE_EMAIL_TARGET, PEOPLE_MAX_PORTFOLIO_CRAWLS } from "../../lib/config.js";
import { normalizeEmailEntries } from "../../lib/emails.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";
import { selectPeopleWithAI, analyzeProfileWithAI } from "../../services/ai.service.js";
import { getCompanySlug, readCounts, collectPeople } from "./list.js";
import {
    GITHUB_RE,
    closeOverlays,
    scrapeProfile,
    scrapeContactInfo,
    collectLinks,
    checkCanMessage,
    scrapeExternalPage,
    crawlPersonalSites
} from "./profile.js";
import { loadCache, saveCache } from "./cache.js";

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const humanDelay = (min = 1800, max = 4000) => sleep(min + Math.random() * (max - min));

const selectTargetsWithAI = async ({ pool, companyName, jobData, slug }) => {
    const candidates = pool.map(({ index, name, degree, headline, mutuals }) => ({
        index, name, degree, headline: (headline || "").slice(0, 200), mutuals
    }));
    if (!candidates.length) return [];

    let rawPicks = [];
    try {
        const response = await selectPeopleWithAI({ candidates, companyName, jobData, limit: PEOPLE_SELECT_LIMIT });
        if (!Array.isArray(response)) {
            log.error("members.selectTargetsWithAI", new Error("Non-array AI selection response"), { slug, company: companyName });
            return [];
        }
        rawPicks = response;
    } catch (error) {
        log.error("members.selectTargetsWithAI", error, { slug, company: companyName });
        return [];
    }

    const poolByIndex = new Map(pool.map(person => [person.index, person]));
    const seenUrls = new Set();
    const selected = [];

    for (const pick of rawPicks) {
        if (!pick || typeof pick !== "object" || !Number.isInteger(pick.index)) continue;
        const person = poolByIndex.get(pick.index);
        if (!person || seenUrls.has(person.url)) continue;
        if (selected.length >= PEOPLE_SELECT_LIMIT) break;

        seenUrls.add(person.url);
        selected.push({
            ...person,
            category: typeof pick.category === "string" && pick.category.trim() ? pick.category.trim() : "other",
            reason: typeof pick.reason === "string" ? pick.reason : null
        });
    }

    return selected;
};

const processOnePerson = async ({ page, person, jobData, companyName, slug, portfolioCrawlBudget, emailPeople }) => {
    const username = new URL(person.url).pathname.split("/").filter(Boolean).pop() || null;
    const entry = {
        platform: "linkedin",
        username,
        name: person.name || null,
        headline: person.headline || null,
        canMessage: false,
        purpose: person.category || null,
        isFounder: person.category === "founder",
        angle: person.reason || null,
        company: companyName,
        url: person.url,
        emails: []
    };
    let portfolioUrl = null;

    try {
        const profile = await scrapeProfile(page, person);
        const contact = await scrapeContactInfo(page, person);
        entry.canMessage = (await checkCanMessage(page, person)).canMessage;

        const githubUrl = contact.anchors.find(href => GITHUB_RE.test(href)) || null;
        const github = githubUrl ? await scrapeExternalPage(page, githubUrl) : null;

        const gathered = {
            profile,
            contact,
            github,
            links: [...new Set([...collectLinks(contact), ...(githubUrl ? [githubUrl] : []), ...(github?.links || [])].filter(Boolean))],
            websites: []
        };

        const applyAnalysis = (analysis) => {
            if (!analysis) return;
            portfolioUrl = analysis.portfolio || portfolioUrl;
            entry.purpose = analysis.purpose || entry.purpose;
            entry.angle = analysis.angle || entry.angle;
            entry.isFounder = analysis.isFounder || entry.isFounder;
            entry.emails = normalizeEmailEntries([
                ...entry.emails,
                ...(Array.isArray(analysis.emails) ? analysis.emails : []).map(e => ({
                    ...e,
                    name: entry.name,
                    company: companyName,
                    source: "profile"
                }))
            ]);
        };

        applyAnalysis(await analyzeProfileWithAI({ person, ...gathered, jobData, companyName }));

        if (!entry.emails.length && emailPeople < PEOPLE_EMAIL_TARGET && portfolioCrawlBudget.used < portfolioCrawlBudget.max) {
            gathered.websites = await crawlPersonalSites({ page, portfolioUrl, links: gathered.links, budget: portfolioCrawlBudget });
            if (gathered.websites.length) {
                applyAnalysis(await analyzeProfileWithAI({ person, ...gathered, jobData, companyName }));
            }
        }
    } catch (error) {
        log.error("members.processOnePerson", error, { slug, url: person.url });
        await saveErrorSnapshot("members.processOnePerson", page, error);
        await closeOverlays(page);
    }

    return entry;
};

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
        const pool = await collectPeople(page, counts.employeeEstimate);
        const selected = await selectTargetsWithAI({ pool, companyName, jobData, slug });

        state = { ...counts, peopleUrl, pool, selected, done: {}, savedAt: new Date().toISOString() };
        await saveCache(slug, state);
    }

    const cachedPool = Array.isArray(state.pool) ? state.pool : [];
    const cachedSelected = Array.isArray(state.selected) ? state.selected : [];
    if (!state.done || typeof state.done !== "object") state.done = {};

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

    const people = [];
    let emailPeople = Object.values(state.done).filter(p => Array.isArray(p?.emails) && p.emails.length).length;

    // One shared external-site crawl budget across the entire company run.
    const portfolioCrawlBudget = { used: 0, max: PEOPLE_MAX_PORTFOLIO_CRAWLS };

    for (const person of targets) {
        const isExtra = !selectedUrls.has(person.url);
        if (isExtra && emailPeople >= PEOPLE_EMAIL_TARGET) break;

        if (state.done[person.url]) {
            const c = state.done[person.url];
            people.push({
                platform: c.platform || "linkedin",
                username: c.username || (c.url ? new URL(c.url).pathname.split("/").filter(Boolean).pop() : null),
                name: c.name ?? null,
                headline: c.headline ?? person.headline ?? null,
                canMessage: Boolean(c.canMessage),
                purpose: c.purpose ?? c.category ?? null,
                isFounder: Boolean(c.isFounder),
                angle: c.angle ?? null,
                company: c.company ?? companyName,
                url: c.url,
                emails: Array.isArray(c.emails) ? c.emails : []
            });
            continue;
        }

        const entry = await processOnePerson({ page, person, jobData, companyName, slug, portfolioCrawlBudget, emailPeople });
        if (entry.emails.length) emailPeople++;

        state.done[person.url] = entry;
        people.push(entry);
        await saveCache(slug, state);

        await page.goto(peopleUrl, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((error) => {
            log.error("members.returnToPeopleList", error, { slug, url: peopleUrl });
        });
        await page.waitForTimeout(1000);
        await humanDelay();
    }

    result.companySize = state.companySize || null;
    result.people = people;

    if (result.data) {
        result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...people.flatMap(p => p.emails)]);
    }

    return result;
}
