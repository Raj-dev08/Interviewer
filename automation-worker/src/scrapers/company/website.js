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

const extractEmailsFromPage = async (pageData, jobData) => {
    const patternEmails = normalizeEmailEntries(
        (pageData.emailCandidates || []).map(email => ({ email, source: "pattern" }))
    );
    const batches = createBottomFirstBatches(pageData.text).slice(0, MAX_WEBSITE_BATCHES);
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

export const scrapeExternalCompanyWebsite = async (page, websiteUrl, result) => {
    const website = normalizePageUrl(websiteUrl);
    if (!website || !result) return result;

    let rootHostname = getHostname(website);
    if (!rootHostname) return result;

    const visitedUrls = new Set();
    const queuedUrls = new Set([website]);
    const emailMap = new Map();
    const queue = [{ url: website, depth: 0 }];
    let pagesVisited = 0;

    while (queue.length > 0 && pagesVisited < MAX_WEBSITE_PAGES) {
        const current = queue.shift();
        const currentUrl = current ? normalizePageUrl(current.url) : null;
        if (!currentUrl || visitedUrls.has(currentUrl)) continue;

        visitedUrls.add(currentUrl);

        try {
            await page.goto(currentUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
            await page.waitForTimeout(1500);

            const pageData = await scrapePageContent(page, currentUrl);
            const resolvedUrl = normalizePageUrl(pageData.url);
            if (!resolvedUrl) throw new Error(`Invalid redirect destination: ${pageData.url}`);

            rootHostname = getHostname(resolvedUrl);
            if (visitedUrls.has(resolvedUrl) && resolvedUrl !== currentUrl) continue;

            visitedUrls.add(resolvedUrl);
            pageData.url = resolvedUrl;

            const extracted = await extractEmailsFromPage(pageData, result.data);
            for (const entry of extracted) emailMap.set(entry.email, entry);
            pagesVisited++;

            if (current.depth >= MAX_WEBSITE_DEPTH || pagesVisited >= MAX_WEBSITE_PAGES) continue;

            const nextUrls = await selectUsefulWebsiteLinks({
                pageData,
                companyName: result.data?.company,
                jobData: result.data,
                rootHostname,
                visitedUrls: new Set([...visitedUrls, ...queuedUrls])
            });

            for (const nextUrl of nextUrls) {
                if (visitedUrls.has(nextUrl) || queuedUrls.has(nextUrl)) continue;
                if (queue.length + pagesVisited >= MAX_WEBSITE_PAGES) break;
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
    return result;
};
