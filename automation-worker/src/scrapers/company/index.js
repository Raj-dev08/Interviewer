// Coordinates company LinkedIn discovery and external website email extraction.
import { isLinkedInCompanyUrl } from "../../lib/urls.js";
import { normalizeEmailEntries } from "../../lib/emails.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";
import { scrapeLinkedInCompany } from "./linkedin.js";
import { scrapeExternalCompanyWebsite } from "./website.js";
import EmailOutreach from "../../models/emailoutreach.model.js";
import jobModel from "../../models/job.model.js";

export const scrapeCompanyPage = async (page, companyUrl, result, options = {}) => {
    const { skipDbLookup = false, websiteOptions = {}, linkedinOptions = {} } = options;
    if (!result || !companyUrl) return result;
    if (!result.data) result.data = {};

    if (!skipDbLookup) {
        const alreadyExists = await jobModel.findOne({
            "companyDetails.linkedinUrl": companyUrl
        }).lean();

        if (alreadyExists) {
            const existingEmails = await EmailOutreach.find({
                jobId: alreadyExists._id
            }).lean();

            return {
                ...result,
                website: alreadyExists.companyDetails?.website || null,
                data: {
                    ...result.data,
                    emails: normalizeEmailEntries(existingEmails.map(({ email, name, purpose, isFounder, angle }) => ({
                        email,
                        name,
                        purpose,
                        isFounder,
                        angle
                    })))
                }
            };
        }
    }

    if (!isLinkedInCompanyUrl(companyUrl)) {
        return scrapeExternalCompanyWebsite(page, companyUrl, result, websiteOptions);
    }

    try {
        const linkedinData = await scrapeLinkedInCompany(page, companyUrl, result.data.company, linkedinOptions);
        result.data.emails = normalizeEmailEntries([...(result.data.emails || []), ...(linkedinData.emails || [])]);
        result.website = linkedinData.website || result.website || null;
        if (linkedinData.aboutDetails) result.linkedinAbout = linkedinData.aboutDetails;

        if (linkedinData.website) {
            result = await scrapeExternalCompanyWebsite(page, linkedinData.website, result, websiteOptions);
        }
    } catch (error) {
        log.error("company.scrapeCompanyPage", error, { url: companyUrl });
        await saveErrorSnapshot("company.scrapeCompanyPage", page, error);
    }

    return result;
};
