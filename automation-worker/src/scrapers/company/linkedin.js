// Scrapes a company's LinkedIn overview and About pages for emails and official website.
import { normalizeLinkedInCompanyUrl, getLinkedInAboutUrl } from "../../lib/urls.js";
import { normalizeEmailEntries } from "../../lib/emails.js";
import { discoverCompanyWebsite } from "../../services/ai.service.js";
import { scrapePageContent } from "../pageScraper.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";

export const scrapeLinkedInCompany = async (page, companyUrl, companyName, options = {}) => {
    const { timeout = 60000, includeAboutDetails = false } = options;
    const baseUrl = normalizeLinkedInCompanyUrl(companyUrl);
    const aboutUrl = getLinkedInAboutUrl(companyUrl);

    if (!baseUrl || !aboutUrl) {
        log.error("company.scrapeLinkedInCompany", new Error("Invalid LinkedIn company URL"), { url: companyUrl });
        return includeAboutDetails ? { emails: [], website: null, aboutDetails: null } : { emails: [], website: null };
    }

    await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout });
    await page.waitForTimeout(2000);

    const companyPage = await scrapePageContent(page, baseUrl);
    let aboutData = null;

    try {
        await page.goto(aboutUrl, { waitUntil: "domcontentloaded", timeout });
        await page.waitForTimeout(2000);

        aboutData = await scrapePageContent(page, aboutUrl);
        if (!/\/about\/?$/i.test(new URL(aboutData.url).pathname)) aboutData = null;
    } catch (error) {
        log.error("company.scrapeAboutPage", error, { url: aboutUrl });
        await saveErrorSnapshot("company.scrapeAboutPage", page, error);
    }

    const emails = normalizeEmailEntries([
        ...companyPage.emailCandidates.map(email => ({ email, source: "linkedin" })),
        ...(aboutData?.emailCandidates || []).map(email => ({ email, source: "linkedin" }))
    ]);

    const website = aboutData ? await discoverCompanyWebsite(aboutData, companyName) : null;
    if (!includeAboutDetails) return { emails, website };

    return {
        emails,
        website,
        aboutDetails: aboutData
            ? { url: aboutData.url, title: aboutData.title, text: aboutData.text?.slice(0, 4000) || null }
            : null
    };
};
