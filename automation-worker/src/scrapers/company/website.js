// Crawls an external company website in bounded breadth-first order to extract emails.
import {
    COMPANY_TEXT_LIMIT,
    MAX_WEBSITE_BATCHES,
    MAX_WEBSITE_PAGES,
    MAX_WEBSITE_DEPTH
} from "../../lib/config.js";
import { normalizeEmailEntries } from "../../lib/emails.js";
import { normalizePageUrl, getHostname } from "../../lib/urls.js";
import { extractWebsiteEmailsWithAI, selectUsefulWebsiteLinks } from "../../services/ai.service.js";
import { scrapePageContent } from "../pageScraper.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";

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

const extractEmailsFromPage = async (pageData, jobData, options = {}) => {
    const {
        textLimit = COMPANY_TEXT_LIMIT,
        maxBatches = MAX_WEBSITE_BATCHES
    } = options;
    const patternEmails = normalizeEmailEntries(
        (pageData.emailCandidates || []).map(email => ({ email, source: "pattern" }))
    );
    const batches = createBottomFirstBatches(pageData.text, textLimit).slice(0, maxBatches);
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

    return normalizeEmailEntries([...patternEmails, ...aiEmailMap.values()]);
};

export const scrapeExternalCompanyWebsite = async (page, websiteUrl, result, options = {}) => {
    const {
        maxPages = MAX_WEBSITE_PAGES,
        maxDepth = MAX_WEBSITE_DEPTH,
        textLimit = COMPANY_TEXT_LIMIT,
        maxBatches = MAX_WEBSITE_BATCHES,
        pageWait = 1500,
        timeout = 60000,
        trackMeta = false
    } = options;

    const website = normalizePageUrl(websiteUrl);
    if (!website || !result) return result;


    const visitedUrls = new Set();
    const queuedUrls = new Set([website]);
    const emailMap = new Map();
    const crawledPages = [];
    const discoveredLinkedInUrls = new Set();
    const queue = [{ url: website, depth: 0 }];
    let pagesVisited = 0;

    while (queue.length > 0 && pagesVisited < maxPages) {
        const current = queue.shift();
        const currentUrl = current ? normalizePageUrl(current.url) : null;
        if (!currentUrl || visitedUrls.has(currentUrl)) continue;

        visitedUrls.add(currentUrl);

        try {
            await page.goto(currentUrl, { waitUntil: "domcontentloaded", timeout });
            await page.waitForTimeout(pageWait);

            const pageData = await scrapePageContent(page, currentUrl, { waitMs: pageWait });
            const resolvedUrl = normalizePageUrl(pageData.url);//will remove the unwanted params better for clean result
            if (!resolvedUrl) throw new Error(`Invalid redirect destination: ${pageData.url}`);

            if (visitedUrls.has(resolvedUrl) && resolvedUrl !== currentUrl) continue;

            visitedUrls.add(resolvedUrl);
            pageData.url = resolvedUrl;

            for (const link of pageData.links || []) {
                if (/linkedin\.com\/company\//i.test(link.href)) discoveredLinkedInUrls.add(link.href);
            }

            const extracted = await extractEmailsFromPage(pageData, result.data, { textLimit, maxBatches });
            for (const entry of extracted) emailMap.set(entry.email, entry);
            pagesVisited++;
            if (trackMeta) crawledPages.push({ url: resolvedUrl, title: pageData.title, emailsFound: extracted.length });

            if (current.depth >= maxDepth || pagesVisited >= maxPages) continue;

            const nextUrls = await selectUsefulWebsiteLinks({
                pageData,
                companyName: result.data?.company,
                jobData: result.data,
                visitedUrls: new Set([...visitedUrls, ...queuedUrls])
            });

            for (const nextUrl of nextUrls) {
                if (visitedUrls.has(nextUrl) || queuedUrls.has(nextUrl)) continue;
                if (queue.length + pagesVisited >= maxPages) break;
                queuedUrls.add(nextUrl);
                queue.push({ url: nextUrl, depth: current.depth + 1 });
            }
        } catch (error) {
            log.error("company.scrapeExternalCompanyWebsite", error, { url: currentUrl });
            await saveErrorSnapshot("company.scrapeExternalCompanyWebsite", page, error);
        }
    }

    result.website = website;
    result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...emailMap.values()]);
    if (trackMeta) {
        result.crawlMeta = {
            pagesVisited,
            crawledPages,
            discoveredLinkedInUrls: [...discoveredLinkedInUrls]
        };
    }
    return result;
};
