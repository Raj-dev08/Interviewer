// BullMQ worker: YC companies -> links -> company worker emails. Console + JSON dump only.
import { Worker, QueueEvents } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import UserAutomation from "../models/userAutomationData.js";
import Job from "../models/job.model.js";
import EmailOutreach from "../models/emailoutreach.model.js";
import SocialOutreach from "../models/socialoutreach.model.js";
import {
    DISCOVERY_MAX_COMPANY_ENRICHMENTS,
    DISCOVERY_MAX_WEBSITE_PAGES,
    DISCOVERY_MAX_WEBSITE_DEPTH,
    DISCOVERY_COMPANY_TEXT_LIMIT,
    DISCOVERY_MAX_WEBSITE_BATCHES,
    DISCOVERY_WEBSITE_PAGE_WAIT,
    DISCOVERY_NAV_TIMEOUT,
    DISCOVERY_SCROLL_ROUNDS,
    DISCOVERY_SCROLL_DELAY,
    YC_COMPANY_LIMIT,
    YC_COMPANY_SKIP
} from "../lib/config.js";
import { launchProfile, launchEphemeralContext, profileExists, waitForLoginState, loadStorageState, saveStorageState } from "../lib/linkedinBrowser.js";
import { companyQueue } from "../lib/company.queue.js";
import { socialQueue } from "../lib/social.queue.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { normalizeLinkedInCompanyUrl, normalizeWebsiteUrl } from "../lib/urls.js";
import { log } from "../lib/logger.js";
import { dumpErrors, dumpResults } from "../lib/errorSnapshot.js";
import { scrapeYCCompanyLinks } from "../scrapers/discovery/ycCompanyPage.js";
import { getCompanyFromLinkedInUser } from "../scrapers/members/companyFromUser.js";
import { askMiniAI } from "../lib/mini.ai.js";

await connectDB();

const companyEvents = new QueueEvents("company", { connection: redis });
const socialEvents = new QueueEvents("social", { connection: redis });

// WAAS companies directory with basic filters, driven by the user's search preference.
const ROLE_MAP = [
    [/engineer|developer|software|backend|frontend|fullstack|full-stack|devops|ml|ai|data/i, "eng"],
    [/design|ux|ui/i, "design"],
    [/product/i, "product"],
    [/sales|account/i, "sales"],
    [/marketing|growth/i, "marketing"],
    [/operations|ops/i, "operations"],
    [/recruit|talent|hr/i, "recruiting"],
    [/science|research/i, "science"],
    [/finance|accounting/i, "finance"],
    [/legal/i, "legal"]
];

const COMPANIES_URL_TEMPLATE = "https://www.workatastartup.com/companies?demographic=any&hasEquity=any&hasSalary=any&industry=any&interviewProcess=any&jobType=fulltime&layout=list-compact&role=ROLE&sortBy=created_desc&tab=any&usVisaNotRequired=any";

const fallbackRole = (preferences = []) => {
    const pref = preferences?.[0] || {};
    const terms = [...(pref.role || []), ...(pref.keywords || [])].join(" ");
    return ROLE_MAP.find(([re]) => re.test(terms))?.[1] || "any";
};

// Mini AI builds the filtered companies URL from the user's search preference; regex fallback if it fails.
const buildCompaniesUrl = async (preferences = []) => {
    const fallback = COMPANIES_URL_TEMPLATE.replace("ROLE", fallbackRole(preferences));

    const answer = await askMiniAI(
        "You build workatastartup.com company-search URLs. Reply with ONLY the full URL, no explanation, no markdown.",
        `URL template (keep every param, only change values that match the preferences):\n${COMPANIES_URL_TEMPLATE}\n\nAllowed role values: eng, design, product, sales, marketing, operations, recruiting, science, finance, legal, any.\njobType: fulltime. sortBy: created_desc.\n\nUser preferences (JSON):\n${JSON.stringify(preferences)}`
    );

    const url = (answer || "").match(/https?:\/\/[^\s"'`]+/)?.[0];
    if (url && url.startsWith("https://www.workatastartup.com/companies")) {
        log.info("discoveryWorker.buildCompaniesUrl", { source: "ai", url });
        return url;
    }

    log.warn("discoveryWorker.buildCompaniesUrl", { source: "fallback", answer, url: fallback });
    return fallback;
};

const getLinkedInStorageState = async (userId, enabled) => {
    if (!enabled || !userId || !profileExists(userId)) return null;
    const userPref = await UserAutomation.findOne({ userId }).select("browserSession").lean();
    if (!userPref?.browserSession?.userConfirmedLogin) return null;

    // Prefer the on-disk snapshot so we never contend for the profile lock with ScrapeJobs.
    const saved = loadStorageState(userId);
    if (saved) return saved;

    let context;
    try {
        context = await launchProfile(userId, { width: 1366, height: 900 });
        const page = context.pages()[0] || await context.newPage();
        await page.goto("https://www.linkedin.com/feed/", { waitUntil: "domcontentloaded", timeout: 45000 });
        const status = await waitForLoginState(page, 4);
        if (status !== "connected") return null;
        const storageState = await context.storageState();
        saveStorageState(userId, storageState);
        return storageState;
    } catch (error) {
        log.error("discoveryWorker.getLinkedInStorageState", error, { userId });
        return null;
    } finally {
        await context?.close().catch(() => { });
    }
};

const collectCompanyCards = (page) => page.evaluate(() => {
    const seen = new Set();
    const cards = [];

    for (const a of document.querySelectorAll('a[href*="/companies/"]')) {
        let parsed;
        try { parsed = new URL(a.href); } catch { continue; }
        if (!/^\/companies\/[^/?#]+$/.test(parsed.pathname)) continue;

        const url = `${parsed.origin}${parsed.pathname}`;
        if (seen.has(url)) continue;
        seen.add(url);
        cards.push({ url, slug: parsed.pathname.split("/").filter(Boolean).pop() });
    }

    return cards;
});

const scrollForCards = async (page, targetCount) => {
    let cards = await collectCompanyCards(page);

    for (let round = 0; round < DISCOVERY_SCROLL_ROUNDS && cards.length < targetCount; round++) {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(DISCOVERY_SCROLL_DELAY);
        const next = await collectCompanyCards(page);
        if (next.length <= cards.length) break;
        cards = next;
    }

    return cards;
};

const buildFounderPeople = (founders = [], companyName) => (founders || []).map(f => ({
    platform: f.linkedin ? "linkedin" : "yc",
    username: f.linkedin ? f.linkedin.split("/").filter(Boolean).pop() : null,
    name: f.name || null, headline: f.role || "Founder", canMessage: false,
    purpose: "founder", isFounder: true, angle: f.bio?.slice(0, 180) || null, company: companyName || null,
    emails: []
}));

const founderProfiles = (founders = []) => (founders || [])
    .filter(f => f.linkedin && /linkedin\.com\/in\//i.test(f.linkedin))
    .map(f => ({ url: f.linkedin, name: f.name || "Unknown", headline: f.role || "Founder" }));

const enrichCompany = async ({ userId, jobId, companyName, website, linkedinUrl, founders = [], storageState, limits = {}, onSubtask = async () => {} }) => {
    const cleanWebsite = normalizeWebsiteUrl(website);
    const cleanLinkedin = normalizeLinkedInCompanyUrl(linkedinUrl);
    const websiteOptions = {
        maxPages: limits.maxWebsitePages ?? DISCOVERY_MAX_WEBSITE_PAGES,
        maxDepth: limits.maxWebsiteDepth ?? DISCOVERY_MAX_WEBSITE_DEPTH,
        textLimit: limits.websiteTextLimit ?? DISCOVERY_COMPANY_TEXT_LIMIT,
        maxBatches: limits.aiBatchSize ?? DISCOVERY_MAX_WEBSITE_BATCHES,
        pageWait: limits.websitePageWait ?? DISCOVERY_WEBSITE_PAGE_WAIT,
        timeout: limits.navTimeout ?? DISCOVERY_NAV_TIMEOUT,
        trackMeta: true
    };

    let companyData = null;
    let socialData = null;

    const canCompany = Boolean(cleanWebsite || (cleanLinkedin && storageState));
    const canSocial = Boolean(cleanLinkedin && storageState);

    if (canCompany || canSocial) {
        await Promise.all([companyEvents.waitUntilReady(), socialEvents.waitUntilReady()]);
    }

    const skipTask = async (stage) => {
        await onSubtask(stage, "skipped");
        return null;
    };

    const companyTask = canCompany
        ? companyQueue.add("ScrapeCompany", {
            userId,
            jobId,
            companyUrl: cleanWebsite || cleanLinkedin,
            linkedinUrl: cleanLinkedin,
            data: { company: companyName },
            storageState: storageState || null,
            publicOnly: !storageState,
            skipDbLookup: true,
            websiteOptions,
            linkedinOptions: { timeout: websiteOptions.timeout, includeAboutDetails: true }
        }).then(q => q.waitUntilFinished(companyEvents, 600000))
            .then(value => { onSubtask("company", "completed"); return value; })
            .catch(error => {
                log.error("discoveryWorker.companyQueue", error, { jobId, company: companyName });
                onSubtask("company", "failed");
                return null;
            })
        : skipTask("company");

    const socialTask = canSocial
        ? socialQueue.add("ScrapeSocial", {
            userId,
            jobId,
            companyUrl: cleanLinkedin,
            data: { company: companyName },
            storageState,
            skipDbLookup: true,
            extraPeople: founderProfiles(founders)
        }).then(q => q.waitUntilFinished(socialEvents, 900000))
            .then(value => { onSubtask("social", "completed"); return value; })
            .catch(error => {
                log.error("discoveryWorker.socialQueue", error, { jobId, company: companyName });
                onSubtask("social", "failed");
                return null;
            })
        : skipTask("social");

    [companyData, socialData] = await Promise.all([companyTask, socialTask]);

    const emails = normalizeEmailEntries([
        ...(companyData?.emails || []),
        ...(socialData?.emails || [])
    ].map(e => (typeof e === "string" ? { email: e, company: companyName } : { ...e, company: e.company || companyName })));

    const people = [...(socialData?.people || []), ...buildFounderPeople(founders, companyName)];

    return {
        website: companyData?.website || cleanWebsite || null,
        companySize: socialData?.companySize || null,
        emails,
        people,
        linkedinAbout: companyData?.linkedinAbout || null,
        websiteCrawl: { pagesVisited: companyData?.crawlMeta?.pagesVisited || 0, pages: companyData?.crawlMeta?.crawledPages || [] }
    };
};

// Persist each company as a Job doc plus its email/social outreach rows.
const persistResults = async (results) => {
    if (!results.length) return;

    const ops = results.map(r => ({
        updateOne: {
            filter: { externalJobId: `yc-company-${r.id}` },
            update: {
                $set: {
                    title: r.name || r.id,
                    company: r.name || r.id,
                    companyDetails: {
                        website: r.website || null,
                        description: null,
                        industry: null,
                        size: r.companySize || null,
                        headquarters: null,
                        linkedinUrl: r.linkedinCompany || null
                    },
                    link: r.ycUrl || null,
                    description: (r.linkedinAbout?.text || "").slice(0, 2000) || null,
                    source: { platform: "yc", externalId: r.id, originalUrl: r.ycUrl || null, scrapedAt: new Date() }
                }
            },
            upsert: true
        }
    }));

    await Job.bulkWrite(ops);

    const externalIds = results.map(r => `yc-company-${r.id}`);
    const jobDocs = await Job.find({ externalJobId: { $in: externalIds } }).select("_id externalJobId").lean();
    const jobIdByKey = new Map(jobDocs.map(d => [d.externalJobId, d._id]));

    const emailDocs = [];
    const socialDocs = [];
    const touched = [];

    for (const r of results) {
        const jobId = jobIdByKey.get(`yc-company-${r.id}`);
        if (!jobId) continue;
        touched.push(jobId);

        for (const e of r.emails || []) {
            emailDocs.push({
                email: e.email, name: e.name ?? null, purpose: e.purpose ?? null,
                isFounder: Boolean(e.isFounder), angle: e.angle ?? null,
                company: e.company ?? r.name, jobId
            });
        }
        for (const p of (r.people || []).filter(x => x.username)) {
            socialDocs.push({
                platform: p.platform || "linkedin",
                username: p.username,
                name: p.name ?? null,
                headline: p.headline ?? null,
                canMessage: Boolean(p.canMessage),
                email: (Array.isArray(p.emails) ? p.emails : []).map(e => typeof e === "string" ? e : e?.email).filter(Boolean),
                purpose: p.purpose ?? null,
                isFounder: Boolean(p.isFounder),
                angle: p.angle ?? null,
                company: p.company ?? r.name,
                jobId
            });
        }
    }

    await Promise.all([
        EmailOutreach.deleteMany({ jobId: { $in: touched } }),
        SocialOutreach.deleteMany({ jobId: { $in: touched } })
    ]);

    if (emailDocs.length) await EmailOutreach.insertMany(emailDocs);
    if (socialDocs.length) await SocialOutreach.insertMany(socialDocs);
};

const runDiscovery = async (job) => {
    const startedAt = Date.now();
    const { userId = null, enrichLinkedIn = true } = job.data || {};
    const limits = job.data?.limits || {};

    log.start({ jobId: job.id });

    let completedUnits = 0;
    let totalUnits = 1; // listing + card collection
    const updateProgress = async (stage, details = {}) => {
        await job.updateProgress({
            stage,
            percentage: totalUnits ? Math.min(100, Math.round((completedUnits / totalUnits) * 100)) : 0,
            completedUnits,
            totalUnits,
            ...details
        });
    };
    const advance = async (stage, details = {}) => {
        completedUnits++;
        await updateProgress(stage, details);
    };

    await updateProgress("listing", { message: "Loading companies listing" });

    const userPref = userId ? await UserAutomation.findOne({ userId }).select("searchPreference").lean() : null;
    const listingUrl = await buildCompaniesUrl(userPref?.searchPreference || []);
    log.info("discoveryWorker.listing", { jobId: job.id, listingUrl });

    const handle = await launchEphemeralContext(null, { width: 1366, height: 900 }, { headless: false });
    const page = handle.context.pages()[0] || await handle.context.newPage();

    const companies = [];
    const errors = [];

    try {
        await page.goto(listingUrl, { waitUntil: "domcontentloaded", timeout: DISCOVERY_NAV_TIMEOUT });
        await page.locator('a[href*="/companies/"]').first()
            .waitFor({ state: "visible", timeout: Math.min(DISCOVERY_NAV_TIMEOUT, 15000) })
            .catch(() => log.warn("discoveryWorker.noCards", { listingUrl }));

        const limit = limits.ycCompanyLimit ?? YC_COMPANY_LIMIT;
        const skip = limits.ycCompanySkip ?? YC_COMPANY_SKIP;
        const cards = (await scrollForCards(page, skip + limit)).slice(skip, skip + limit);
        log.info("discoveryWorker.cards", { jobId: job.id, found: cards.length });

        totalUnits += cards.length; // one unit per YC company page visit
        await advance("listing", { message: `Found ${cards.length} companies` });

        for (const [i, card] of cards.entries()) {
            log.info("discoveryWorker.company", { progress: `${i + 1}/${cards.length}`, url: card.url });

            // The scraper returns an empty fallback on page errors - retry once if nothing came back.
            const isEmpty = (links) => !links.name && !links.website && !links.linkedinUrl && !links.founders.length;
            let links;
            try {
                links = await scrapeYCCompanyLinks(page, card.url, {
                    timeout: limits.navTimeout ?? DISCOVERY_NAV_TIMEOUT
                });
                if (isEmpty(links)) {
                    log.warn("discoveryWorker.ycPage.retry", { url: card.url });
                    links = await scrapeYCCompanyLinks(page, card.url, {
                        timeout: limits.navTimeout ?? DISCOVERY_NAV_TIMEOUT
                    });
                }
            } catch (error) {
                errors.push({ stage: "yc_page", url: card.url, error: error.message });
                log.error("discoveryWorker.ycPage", error, { url: card.url });
                links = { name: null, slug: card.slug, website: null, linkedinUrl: null, founders: [] };
            }

            if (page.isClosed()) {
                errors.push({ stage: "yc_page", url: card.url, error: "browser page closed" });
                log.error("discoveryWorker.pageClosed", { url: card.url });
                completedUnits += cards.length - i; // current + remaining cards won't get units
                await updateProgress("yc_page", { message: "Browser closed, stopping card loop" });
                break;
            }

            await advance("yc_page", { currentCompany: links.name || card.slug, current: i + 1, total: cards.length });

            companies.push({
                id: links.slug || card.slug,
                name: links.name || card.slug,
                ycUrl: card.url,
                website: links.website,
                linkedinCompany: links.linkedinUrl,
                founders: links.founders
            });
        }
    } finally {
        await handle.close().catch(() => { });
    }

    const storageState = companies.length ? await getLinkedInStorageState(userId, enrichLinkedIn) : null;

    // YC rarely links the LinkedIn company page, so find it through a founder's profile experience.
    const missingLinkedIn = companies.filter(c => !c.linkedinCompany && founderProfiles(c.founders).length);
    if (storageState && missingLinkedIn.length) {
        totalUnits += missingLinkedIn.length;
        await updateProgress("founder_lookup", { message: `Resolving LinkedIn companies for ${missingLinkedIn.length} companies` });

        const unitsBefore = completedUnits;
        try {
            const liHandle = await launchEphemeralContext(storageState, { width: 1366, height: 900 });
            const liPage = liHandle.context.pages()[0] || await liHandle.context.newPage();
            try {
                for (const company of missingLinkedIn) {
                    for (const founder of founderProfiles(company.founders).slice(0, 2)) {
                        if (liPage.isClosed()) break;
                        let companyUrl = await getCompanyFromLinkedInUser(liPage, {
                            profileUrl: founder.url,
                            companyName: company.name
                        });
                        // null can mean "no match" or a failed page load - retry once if the profile never loaded.
                        if (!companyUrl && !liPage.isClosed() && !/linkedin\.com\/in\//i.test(liPage.url())) {
                            companyUrl = await getCompanyFromLinkedInUser(liPage, {
                                profileUrl: founder.url,
                                companyName: company.name
                            });
                        }
                        if (companyUrl) {
                            company.linkedinCompany = normalizeLinkedInCompanyUrl(companyUrl);
                            log.info("discoveryWorker.foundLinkedInCompany", { company: company.name, linkedinUrl: company.linkedinCompany, via: founder.url });
                            break;
                        }
                    }
                    await advance("founder_lookup", { currentCompany: company.name });
                }
            } finally {
                await liHandle.close().catch(() => { });
            }
        } catch (error) {
            // Mark the remaining founder-lookup units done so progress doesn't stall, then continue.
            completedUnits = Math.max(completedUnits, unitsBefore + missingLinkedIn.length);
            await updateProgress("founder_lookup", { message: `Founder lookup failed: ${error.message}` });
            log.error("discoveryWorker.founderLookup", error, { jobId: job.id });
        }
    }

    const maxEnrichments = limits?.maxEnrichments ?? DISCOVERY_MAX_COMPANY_ENRICHMENTS;
    const targets = companies.slice(0, maxEnrichments).filter(c => c.website || c.linkedinCompany);
    for (const company of companies.slice(0, maxEnrichments).filter(c => !c.website && !c.linkedinCompany)) {
        log.info("discoveryWorker.skipEnrichment", { company: company.name, reason: "no website or LinkedIn URL found" });
    }

    totalUnits += targets.length * 2; // company scrape + social scrape per target
    await updateProgress("enrich", { message: `Enriching ${targets.length} companies` });

    const enrichmentResults = await Promise.all(targets.map(async (company, idx) => {
        const enriched = await enrichCompany({
            userId, jobId: `${job.id}-c${idx}`, companyName: company.name,
            website: company.website, linkedinUrl: company.linkedinCompany,
            founders: company.founders, storageState, limits,
            onSubtask: (stage, message) => advance(`enrich_${stage}`, { company: company.name, message })
        });
        return { id: company.id, enriched };
    }));
    const enrichedMap = new Map(enrichmentResults.map(r => [r.id, r.enriched]));

    const results = companies.map(company => {
        const enriched = enrichedMap.get(company.id);
        return {
            id: company.id,
            name: company.name,
            ycUrl: company.ycUrl,
            website: enriched?.website || company.website || null,
            linkedinCompany: company.linkedinCompany || null,
            companySize: enriched?.companySize || null,
            founders: company.founders,
            emails: enriched?.emails || [],
            people: enriched?.people || [],
            linkedinAbout: enriched?.linkedinAbout || null,
            websiteCrawl: enriched?.websiteCrawl || { pagesVisited: 0, pages: [] }
        };
    });

    totalUnits += 1; // persist
    try {
        await persistResults(results);
        await advance("persisting", { message: `Saved ${results.length} companies` });
        log.info("discoveryWorker.persisted", { jobId: job.id, companies: results.length });
    } catch (persistError) {
        completedUnits++;
        await updateProgress("persisting", { message: `Persist failed: ${persistError.message}` });
        log.error("discoveryWorker.persistResults", persistError, { jobId: job.id });
    }

    if (errors.length) await dumpErrors(`discovery-${job.id}`, errors);

    const summary = {
        jobId: job.id,
        durationMs: Date.now() - startedAt,
        listingUrl,
        companies: results,
        errors
    };

    const resultsFile = await dumpResults(`discovery-${job.id}`, summary);
    try {
        console.log("[RESULTS]", JSON.stringify(summary, null, 2));
    } catch (stringifyError) {
        log.error("discoveryWorker.printResults", stringifyError, { jobId: job.id });
    }
    log.info("discoveryWorker.resultsSaved", { jobId: job.id, file: resultsFile, companies: results.length });

    await job.updateProgress({ stage: "completed", percentage: 100 });
    log.done({ jobId: job.id, durationMs: summary.durationMs, scraped: results.length, failed: errors.length });
    return summary;
};

const discoveryWorker = new Worker("discovery", async (job) => {
    if (job.name === "DiscoverAll") {
        return runDiscovery(job);
    }
}, {
    concurrency: 1,
    connection: redis
});

discoveryWorker.on("failed", (job, error) => {
    log.error("discoveryWorker.failed", error, { jobId: job?.id, name: job?.name, attemptsMade: job?.attemptsMade });
});

discoveryWorker.on("completed", (job) => {
    log.info("discoveryWorker.completed", { jobId: job?.id, name: job?.name, attemptsMade: job?.attemptsMade });
});

const shutdown = async () => {
    await Promise.all([discoveryWorker.close(), companyEvents.close(), socialEvents.close()]);
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
