// Coordinates company LinkedIn discovery and external website email extraction.
import { isLinkedInCompanyUrl } from "../../lib/urls.js";
import { normalizeEmailEntries } from "../../lib/emails.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";
import { scrapeLinkedInCompany } from "./linkedin.js";
import { scrapeExternalCompanyWebsite } from "./website.js";

export const scrapeCompanyPage = async (page, companyUrl, result) => {
    if (!result || !companyUrl) return result;
    if (!result.data) result.data = {};

    if (!isLinkedInCompanyUrl(companyUrl)) {
        return scrapeExternalCompanyWebsite(page, companyUrl, result);
    }

    try {
        const { emails, website } = await scrapeLinkedInCompany(page, companyUrl, result.data.company);
        result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...emails]);
        result.website = website || result.website || null;

        if (website) {
            result = await scrapeExternalCompanyWebsite(page, website, result);
        }
    } catch (error) {
        log.error("company.scrapeCompanyPage", error, { url: companyUrl });
        await saveErrorSnapshot("company.scrapeCompanyPage", page, error);
    }

    return result;
};
