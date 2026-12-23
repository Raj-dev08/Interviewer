// Orchestrates LinkedIn company member discovery, AI target selection, and contact extraction.
import { PEOPLE_SELECT_LIMIT, PEOPLE_EMAIL_TARGET, PEOPLE_MAX_PORTFOLIO_CRAWLS } from "../../lib/config.js";
import { normalizeEmailEntries } from "../../lib/emails.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";
import { selectPeopleWithAI, pickPortfolioWithAI, analyzeProfileWithAI } from "../../services/ai.service.js";
import { getCompanySlug, readCounts, collectPeople } from "./list.js";
import { closeOverlays, getAllInfo } from "./profile.js";
import { scrapeExternalPage, toWebsite } from "./external.js";
import { GITHUB_RE, usernameOf } from "./helpers.js";
import { loadCache, saveCache } from "./cache.js";
import SocialOutreach from "../../models/socialoutreach.model.js";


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

    const poolByIndex = new Map(pool.map(person => [person.index, person])); // to figure out ai isnt creating stuff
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

const MIN_EMAIL_CANDIDATES = 1;

// Cached entries from older runs have no github/portfolio, so they default to null.
const fromCache = (c, person, companyName) => ({
    platform: c.platform || "linkedin",
    username: c.username || usernameOf(c.url),
    name: c.name ?? null,
    headline: c.headline ?? person.headline ?? null,
    canMessage: Boolean(c.canMessage),
    purpose: c.purpose ?? c.category ?? null,
    isFounder: Boolean(c.isFounder),
    angle: c.angle ?? null,
    company: c.company ?? companyName,
    github: c.github ?? null,
    portfolio: c.portfolio ?? null,
    url: c.url,
    emails: Array.isArray(c.emails) ? c.emails : []
});

const applyAnalysis = (entry, analysis) => {
    if (!analysis) return;
    entry.purpose = analysis.purpose || entry.purpose;
    entry.angle = analysis.angle || entry.angle;
    entry.isFounder = analysis.isFounder || entry.isFounder;
    entry.emails = normalizeEmailEntries([
        ...entry.emails,
        ...analysis.emails.map(e => ({ ...e, name: entry.name, company: entry.company, source: "profile" }))
    ]);
};

const processOnePerson = async ({ page, person, jobData, companyName, slug, portfolioCrawlBudget, emailPeople }) => {
    const entry = {
        platform: "linkedin",
        username: usernameOf(person.url),
        name: person.name || null,
        headline: person.headline || null,
        canMessage: false,
        purpose: person.category || null,
        isFounder: person.category === "founder",
        angle: person.reason || null,
        company: companyName,
        github: null,
        portfolio: null,
        url: person.url,
        emails: []
    };

    try {
        // 1. Profile page (text + links), message check, contact overlay (emails + links).
        const info = await getAllInfo(page, person);
        entry.canMessage = info.canMessage;

        // 2. GitHub is a raw URL test; the mini AI looks for a portfolio in whatever links are left.
        entry.github = info.links.find(({ url }) => GITHUB_RE.test(url))?.url || null;
        entry.portfolio = await pickPortfolioWithAI({
            person,
            links: info.links.filter(({ url }) => !GITHUB_RE.test(url))
        });
        let github, portfolio;
        if (info.contact.emails.length < MIN_EMAIL_CANDIDATES && portfolioCrawlBudget.used < portfolioCrawlBudget.max && emailPeople < PEOPLE_EMAIL_TARGET) {
            if (entry.github && portfolioCrawlBudget.used < portfolioCrawlBudget.max) {
                portfolioCrawlBudget.used++;
                github = await scrapeExternalPage(page, entry.github);
            }
            if (entry.portfolio && portfolioCrawlBudget.used < portfolioCrawlBudget.max) {
                portfolioCrawlBudget.used++;
                portfolio = await scrapeExternalPage(page, entry.portfolio);
            }


        }

        // 3. Scrape only what we found.
        const websites = portfolio ? [toWebsite(portfolio)] : [];


        // 5. One main AI call (JSON): emails, purpose, founder flag, angle.
        applyAnalysis(entry, await analyzeProfileWithAI({
            person,
            profile: info.profile,
            contact: info.contact,
            github: github && toWebsite(github),
            websites,
            jobData,
            companyName
        }));
    } catch (error) {
        log.error("members.processOnePerson", error, { slug, url: person.url });
        await saveErrorSnapshot("members.processOnePerson", page, error);
        await closeOverlays(page);
    }

    return entry;
};

export async function scrapeAssociatedMembers(page, result, linkedinUrl, options = {}) {
    const { skipDbLookup = false, extraPeople = [] } = options;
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

    // Explicit profile targets (e.g. YC founders) are processed first and never treated as extras.
    const extraTargets = (Array.isArray(extraPeople) ? extraPeople : [])
        .filter(p => p && typeof p.url === "string" && /linkedin\.com\/in\//i.test(p.url))
        .map((p, i) => ({
            url: p.url,
            name: p.name || "Unknown",
            headline: p.headline || null,
            degree: null,
            mutuals: null,
            index: -(i + 1),
            category: "founder",
            reason: "Founder"
        }));
    const priorityUrls = new Set(extraTargets.map(p => p.url));

    const seenTargetUrls = new Set();
    const targets = [...extraTargets, ...cachedSelected, ...fallbackTargets].filter(p => {
        if (!p?.url || seenTargetUrls.has(p.url)) return false;
        seenTargetUrls.add(p.url);
        return true;
    });

    // Find people already stored in MongoDB.
    let existingUsernames = new Set();
    if (!skipDbLookup) {
        const targetUsernames = targets.map(p => usernameOf(p.url)).filter(Boolean);
        const existingPeople = await SocialOutreach.find({
            platform: "linkedin",
            username: { $in: targetUsernames }
        }).select("username").lean();
        existingUsernames = new Set(existingPeople.map(p => p.username));
    }

    const people = [];
    let emailPeople = Object.values(state.done).filter(p => Array.isArray(p?.emails) && p.emails.length).length;

    // One shared external-site crawl budget across the entire company run.
    const portfolioCrawlBudget = { used: 0, max: PEOPLE_MAX_PORTFOLIO_CRAWLS };

    for (const person of targets) {
        if (page.isClosed()) {
            log.error("members.pageClosed", { slug, remaining: targets.length - people.length });
            break;
        }

        const username = usernameOf(person.url);

        // Skip anyone already stored in the database.
        if (username && existingUsernames.has(username)) continue;

        const isExtra = !selectedUrls.has(person.url) && !priorityUrls.has(person.url);
        if (isExtra && emailPeople >= PEOPLE_EMAIL_TARGET) break;


        if (state.done[person.url]) {
            const c = state.done[person.url];
            if (people.some((p) => p.url === c.url)) continue; // if we later push multi agents running parralel

            people.push(fromCache(c, person, companyName));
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