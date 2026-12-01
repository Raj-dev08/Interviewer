import {
    COMPANY_TEXT_LIMIT,
    MAX_WEBSITE_BATCHES,
    MAX_WEBSITE_PAGES,
    MAX_WEBSITE_DEPTH
} from "../lib/config.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { normalizePageUrl, getHostname } from "../lib/urls.js";
import { extractWebsiteEmailsWithAI, selectUsefulWebsiteLinks } from "../services/ai.service.js";
import { scrapePageContent } from "./pageScraper.js";
import log from "../lib/logger.js";

// BOTTOM-FIRST TEXT BATCHING

const createBottomFirstBatches = (text, batchSize = COMPANY_TEXT_LIMIT) => {
    if (!text) return [];

    const batches = [];
    for (let end = text.length; end > 0;) {
        const start = Math.max(0, end - batchSize);
        batches.push(text.slice(start, end));
        end = start;
    }
    return batches;
};

// EXTRACT EMAILS FROM ONE WEBSITE PAGE

const extractEmailsFromWebsitePage = async (pageData, jobData) => {
    const patternEmails = normalizeEmailEntries(
        (pageData.emailCandidates || []).map(email => ({ email, source: "pattern" }))
    );
    const allBatches = createBottomFirstBatches(pageData.text);
    const batches = allBatches.slice(0, MAX_WEBSITE_BATCHES);

    const aiEmailMap = new Map();

    for (let index = 0; index < batches.length; index++) {
        const emails = await extractWebsiteEmailsWithAI({
            pageData,
            batch: batches[index],
            batchNumber: index + 1,
            totalBatches: batches.length,
            jobData
        });
        for (const entry of emails) aiEmailMap.set(entry.email, entry);
    }

    const aiEmails = [...aiEmailMap.values()];

    return {
        patternEmails,
        aiEmails,
        finalEmails: normalizeEmailEntries([...patternEmails, ...aiEmails]),
        batchesProcessed: batches.length
    };
};

// RECURSIVE WEBSITE SCRAPER
// Redirects are followed. The final destination becomes the new crawl domain.

export const scrapeExternalCompanyWebsite = async (page, websiteUrl, result) => {
    const startedAt = Date.now();
    const website = normalizePageUrl(websiteUrl);
    if (!website || !result) return result;

    let rootHostname = getHostname(website);
    if (!rootHostname) return result;

    const visitedUrls = new Set();
    const queuedUrls = new Set();
    const pages = [];
    const redirects = [];
    const crawlErrors = [];
    const websiteEmailMap = new Map();

    const queue = [{ url: website, depth: 0 }];
    queuedUrls.add(website);

    log("COMPANY WEBSITE", "Starting website scraping", {
        company: result.data?.company,
        website
    });

    while (queue.length > 0 && pages.length < MAX_WEBSITE_PAGES) {
        const current = queue.shift();
        if (!current) continue;

        const currentUrl = normalizePageUrl(current.url);
        if (!currentUrl || visitedUrls.has(currentUrl)) continue;

        visitedUrls.add(currentUrl);

        try {
            log("COMPANY WEBSITE", "Scraping page", {
                url: currentUrl,
                depth: current.depth
            });

            await page.goto(currentUrl, {
                waitUntil: "domcontentloaded",
                timeout: 60000
            });

            await page.waitForTimeout(1500);

            const pageData = await scrapePageContent(page, currentUrl);
            const resolvedUrl = normalizePageUrl(pageData.url);

            if (!resolvedUrl) throw new Error(`Invalid redirect destination: ${pageData.url}`);

            // Do not reject a different hostname.
            // Record the redirect and continue on the destination domain.
            if (resolvedUrl !== currentUrl) {
                const redirectInfo = {
                    requestedUrl: currentUrl,
                    resolvedUrl,
                    previousHostname: getHostname(currentUrl),
                    destinationHostname: getHostname(resolvedUrl),
                    depth: current.depth,
                    redirectedAt: new Date().toISOString()
                };

                redirects.push(redirectInfo);
                log("COMPANY WEBSITE", "Redirect followed", redirectInfo);
            }

            // The selected page has redirected. Use its destination hostname
            // as the domain for subsequent relevant links.
            rootHostname = getHostname(resolvedUrl);

            if (visitedUrls.has(resolvedUrl) && resolvedUrl !== currentUrl) {
                log("COMPANY WEBSITE", "Redirect destination already visited", {
                    requestedUrl: currentUrl,
                    resolvedUrl
                });
                continue;
            }

            visitedUrls.add(resolvedUrl);
            pageData.url = resolvedUrl;

            const extraction = await extractEmailsFromWebsitePage(pageData, result.data);

            for (const entry of extraction.finalEmails) websiteEmailMap.set(entry.email, entry);

            pages.push({
                url: pageData.url,
                requestedUrl: currentUrl,
                redirected: resolvedUrl !== currentUrl,
                title: pageData.title,
                text: pageData.text,
                links: pageData.links,
                emailCandidates: pageData.emailCandidates,
                patternEmails: extraction.patternEmails,
                aiEmails: extraction.aiEmails,
                batchesProcessed: extraction.batchesProcessed,
                depth: current.depth,
                scrapedAt: pageData.scrapedAt
            });

            log("COMPANY WEBSITE", "Page completed", {
                requestedUrl: currentUrl,
                resolvedUrl: pageData.url,
                redirected: resolvedUrl !== currentUrl,
                hostname: rootHostname,
                emailsFound: extraction.finalEmails.length,
                linksFound: pageData.links.length
            });

            if (current.depth >= MAX_WEBSITE_DEPTH) continue;
            if (pages.length >= MAX_WEBSITE_PAGES) continue;

            const selectedUrls = await selectUsefulWebsiteLinks({
                pageData,
                companyName: result.data?.company,
                jobData: result.data,
                rootHostname,
                visitedUrls: new Set([...visitedUrls, ...queuedUrls])
            });

            for (const selectedUrl of selectedUrls) {
                if (visitedUrls.has(selectedUrl) || queuedUrls.has(selectedUrl)) continue;
                if (queue.length + pages.length >= MAX_WEBSITE_PAGES) break;

                queuedUrls.add(selectedUrl);
                queue.push({ url: selectedUrl, depth: current.depth + 1 });
            }
        } catch (error) {
            const failure = {
                url: currentUrl,
                depth: current.depth,
                error: error.message,
                failedAt: new Date().toISOString()
            };

            crawlErrors.push(failure);
            log("COMPANY WEBSITE ERROR", "Page scraping failed", failure);
        }
    }

    const websiteEmails = [...websiteEmailMap.values()];

    result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...websiteEmails]);

    result.companyData = {
        ...(result.companyData || {}),
        website,
        finalWebsiteHostname: rootHostname,
        websiteTitle: pages[0]?.title || null,
        websitePages: pages,
        websitePagesVisited: pages.length,
        websiteLinksFound: pages.reduce((total, pageData) => total + pageData.links.length, 0),
        websiteEmails,
        websiteBatchesProcessed: pages.reduce((total, pageData) => total + pageData.batchesProcessed, 0),
        websiteRedirects: redirects,
        websiteErrors: crawlErrors,
        websiteCrawl: {
            maxPages: MAX_WEBSITE_PAGES,
            maxDepth: MAX_WEBSITE_DEPTH,
            pagesVisited: pages.length,
            redirectsFollowed: redirects.length,
            errors: crawlErrors.length,
            completedAt: new Date().toISOString()
        }
    };

    log("COMPANY WEBSITE", "Website scraping completed", {
        company: result.data?.company,
        website,
        finalHostname: rootHostname,
        pagesVisited: pages.length,
        redirectsFollowed: redirects.length,
        errors: crawlErrors.length,
        emails: result.data.emails,
        durationMs: Date.now() - startedAt
    });

    return result;
};
