import {
    isLinkedInCompanyUrl,
    normalizeLinkedInCompanyUrl,
    getLinkedInAboutUrl
} from "../lib/urls.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { discoverCompanyWebsite } from "../services/ai.service.js";
import { scrapePageContent } from "./pageScraper.js";
import { scrapeExternalCompanyWebsite } from "./websiteCrawler.js";
import log from "../lib/logger.js";

// COMPANY DISCOVERY FLOW

export const scrapeCompanyPage = async (page, companyUrl, result) => {
    const startedAt = Date.now();

    if (!result || !companyUrl) return result;

    const isLinkedIn = isLinkedInCompanyUrl(companyUrl);

    log("COMPANY SCRAPER", "Starting company discovery", {
        company: result.data?.company,
        companyUrl,
        isLinkedIn
    });

    if (!isLinkedIn) return scrapeExternalCompanyWebsite(page, companyUrl, result);

    const companyBaseUrl = normalizeLinkedInCompanyUrl(companyUrl);
    const aboutUrl = getLinkedInAboutUrl(companyUrl);

    if (!companyBaseUrl || !aboutUrl) {
        log("COMPANY SCRAPER ERROR", "Could not normalize LinkedIn company URL", { companyUrl });
        return result;
    }

    try {
        await page.goto(companyBaseUrl, {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        await page.waitForTimeout(2000);

        const companyPage = await scrapePageContent(page, companyBaseUrl);
        const companyPageEmails = companyPage.emailCandidates;

        log("COMPANY LINKEDIN", "Company page extracted", {
            url: companyPage.url,
            emails: companyPageEmails
        });

        let aboutData = null;

        try {
            await page.goto(aboutUrl, {
                waitUntil: "domcontentloaded",
                timeout: 60000
            });

            await page.waitForTimeout(2000);

            aboutData = await scrapePageContent(page, aboutUrl);

            const resolvedPath = new URL(aboutData.url).pathname;

            if (!/\/about\/?$/i.test(resolvedPath)) {
                log("COMPANY LINKEDIN", "About page redirected", {
                    requestedUrl: aboutUrl,
                    resolvedUrl: aboutData.url
                });
                aboutData = null;
            } else {
                log("COMPANY LINKEDIN", "About page extracted", {
                    url: aboutData.url,
                    emails: aboutData.emailCandidates
                });
            }
        } catch (error) {
            log("COMPANY LINKEDIN ERROR", "About page failed", {
                aboutUrl,
                error: error.message
            });
        }

        const aboutEmails = aboutData?.emailCandidates || [];
        const linkedinEmails = normalizeEmailEntries([
            ...companyPageEmails.map(email => ({ email, source: "linkedin" })),
            ...aboutEmails.map(email => ({ email, source: "linkedin" }))
        ]);

        let discoveredWebsite = null;
        if (aboutData) discoveredWebsite = await discoverCompanyWebsite(aboutData, result.data?.company);

        result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...linkedinEmails]);

        result.companyData = {
            ...(result.companyData || {}),
            linkedinUrl: companyBaseUrl,
            aboutUrl,
            discoveredWebsite,
            linkedinEmails,
            linkedinPages: {
                company: companyPage,
                about: aboutData
            }
        };

        if (discoveredWebsite) {
            result = await scrapeExternalCompanyWebsite(page, discoveredWebsite, result);
        } else {
            log("COMPANY SCRAPER", "No external website discovered", { company: result.data?.company });
        }

        log("COMPANY SCRAPER", "Company discovery completed", {
            company: result.data?.company,
            website: result.companyData?.website || null,
            pagesVisited: result.companyData?.websitePagesVisited || 0,
            emails: result.data?.emails,
            durationMs: Date.now() - startedAt
        });

        return result;
    } catch (error) {
        log("COMPANY SCRAPER ERROR", "LinkedIn discovery failed", {
            company: result.data?.company,
            companyUrl,
            error: error.message,
            durationMs: Date.now() - startedAt
        });
        return result;
    }
};
