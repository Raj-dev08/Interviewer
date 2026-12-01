import { openai, AI_MODEL, parseAIJson } from "../lib/ai.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { normalizeWebsiteUrl, getHostname, normalizePageUrl, isSameWebsiteDomain } from "../lib/urls.js";
import * as jobExtraction from "../prompts/jobExtraction.js";
import * as websiteDiscovery from "../prompts/websiteDiscovery.js";
import * as linkSelection from "../prompts/linkSelection.js";
import * as emailExtraction from "../prompts/websiteEmailExtraction.js";
import * as peopleSelection from "../prompts/peopleSelection.js";
import * as profileAnalysis from "../prompts/profileAnalysis.js";
import log from "../lib/logger.js";

// GENERIC AI CALL — prompt in, validated JSON out, retries on failure

const defaultRetry = (lastError, previousOutput) => `
Your previous response failed.

Error: ${lastError}

Previous response:
${previousOutput || "No response available"}

Return valid JSON only matching the requested format.
`;

export const askAI = async ({
    system,
    user,
    validate,
    context,
    buildRetry,
    maxAttempts = 3,
    temperature = 0.1,
    step = "AI"
}) => {
    const retryMessage = buildRetry || defaultRetry;
    let lastError;
    let previousOutput;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const messages = [
                { role: "system", content: system },
                { role: "user", content: user }
            ];

            if (attempt > 1) {
                messages.push({ role: "user", content: retryMessage(lastError, previousOutput) });
            }

            const decision = await openai.chat.completions.create({
                model: AI_MODEL,
                messages,
                temperature
            });

            const content = decision.choices[0]?.message?.content;
            if (!content) throw new Error("AI returned an empty response.");

            previousOutput = content;

            const result = parseAIJson(content);
            if (validate) await validate(result, context);

            return result;
        } catch (error) {
            lastError = error.message;
            log(`${step} ERROR`, "AI attempt failed", { attempt, error: error.message });
        }
    }

    throw new Error(`AI extraction failed after ${maxAttempts} attempts: ${lastError}`);
};

// JOB DATA EXTRACTION

export const extractJobWithAI = async (pageData) => {
    const result = await askAI({
        system: jobExtraction.system,
        user: jobExtraction.buildUser(pageData),
        validate: jobExtraction.validate,
        context: { pageData },
        buildRetry: jobExtraction.buildRetry,
        maxAttempts: 3,
        step: "JOB AI"
    });

    log("JOB AI", "Job data extracted", {
        title: result.title,
        company: result.company
    });

    return result;
};

// LINKEDIN ABOUT PAGE WEBSITE DISCOVERY

export const discoverCompanyWebsite = async (aboutData, companyName) => {
    const links = aboutData.links.filter(link => {
        const url = normalizeWebsiteUrl(link.href);
        if (!url) return false;

        const hostname = getHostname(url);
        return hostname !== "linkedin.com" && !hostname.endsWith(".linkedin.com");
    });

    if (!links.length) return null;

    log("WEBSITE DISCOVERY", "Evaluating LinkedIn About page links", {
        company: companyName,
        linksFound: links.length
    });

    try {
        const parsed = await askAI({
            system: websiteDiscovery.system,
            user: websiteDiscovery.buildUser({ aboutData, companyName, links }),
            maxAttempts: 1,
            step: "WEBSITE DISCOVERY"
        });

        if (typeof parsed.website !== "string") return null;

        const matchedLink = links.find(link => link.href === parsed.website);

        if (!matchedLink) {
            log("WEBSITE DISCOVERY", "AI selected an invalid website URL", {
                selected: parsed.website
            });
            return null;
        }

        const website = normalizeWebsiteUrl(matchedLink.href);

        log("WEBSITE DISCOVERY", "Official website discovered", {
            company: companyName,
            website
        });

        return website;
    } catch (error) {
        log("WEBSITE DISCOVERY ERROR", "AI discovery failed", {
            company: companyName,
            error: error.message
        });
        return null;
    }
};

// AI WEBSITE LINK SELECTION

export const selectUsefulWebsiteLinks = async ({
    pageData,
    companyName,
    jobData,
    rootHostname,
    visitedUrls
}) => {
    const candidates = [];

    for (const link of pageData.links || []) {
        const normalizedUrl = normalizePageUrl(link.href);
        if (!normalizedUrl) continue;
        if (!isSameWebsiteDomain(normalizedUrl, rootHostname)) continue;
        if (visitedUrls.has(normalizedUrl)) continue;

        const parsedUrl = new URL(normalizedUrl);
        if (/\.(pdf|png|jpe?g|gif|svg|webp|zip|rar|docx?|xlsx?|pptx?|mp4|mp3|css|js|xml)$/i.test(parsedUrl.pathname)) continue;

        candidates.push({ text: link.text || "", href: normalizedUrl });
    }

    const uniqueCandidates = [...new Map(candidates.map(link => [link.href, link])).values()];
    if (!uniqueCandidates.length) return [];

    log("WEBSITE CRAWLER", "Evaluating website links", {
        page: pageData.url,
        links: uniqueCandidates.length
    });

    try {
        const parsed = await askAI({
            system: linkSelection.system,
            user: linkSelection.buildUser({ pageData, companyName, jobData, uniqueCandidates }),
            maxAttempts: 1,
            step: "WEBSITE CRAWLER"
        });

        if (!Array.isArray(parsed.urls)) throw new Error("AI response must contain a urls array.");

        const allowedUrls = new Set(uniqueCandidates.map(link => link.href));

        const selectedUrls = [...new Set(
            parsed.urls
                .filter(url => typeof url === "string")
                .map(normalizePageUrl)
                .filter(Boolean)
                .filter(url => allowedUrls.has(url))
                .filter(url => isSameWebsiteDomain(url, rootHostname))
                .filter(url => !visitedUrls.has(url))
        )].slice(0, 5);

        log("WEBSITE CRAWLER", "Selected pages", {
            sourcePage: pageData.url,
            selected: selectedUrls
        });

        return selectedUrls;
    } catch (error) {
        log("WEBSITE CRAWLER ERROR", "AI link evaluation failed", {
            page: pageData.url,
            error: error.message
        });
        return [];
    }
};

// AI WEBSITE EMAIL EXTRACTION

export const extractWebsiteEmailsWithAI = async ({
    pageData,
    batch,
    batchNumber,
    totalBatches,
    jobData
}) => {
    const candidates = new Set(pageData.emailCandidates || []);
    if (!candidates.size) return [];

    try {
        const parsed = await askAI({
            system: emailExtraction.system,
            user: emailExtraction.buildUser({
                pageData,
                batch,
                batchNumber,
                totalBatches,
                jobData,
                candidates: [...candidates]
            }),
            validate: emailExtraction.validate,
            context: { candidates },
            maxAttempts: 1,
            step: "WEBSITE EMAIL AI"
        });

        return normalizeEmailEntries(
            parsed.emails.map(entry => ({ ...entry, source: "ai" }))
        );
    } catch (error) {
        log("WEBSITE EMAIL AI ERROR", "Batch extraction failed", {
            page: pageData.url,
            batch: batchNumber,
            error: error.message
        });
        return [];
    }
};

export const selectPeopleWithAI = async ({ candidates, companyName, jobData, limit }) => {
    try {
        const parsed = await askAI({
            system: peopleSelection.system,
            user: peopleSelection.buildUser({ companyName, jobData, candidates, limit }),
            validate: peopleSelection.validate,
            context: { candidates, limit },
            buildRetry: peopleSelection.buildRetry,
            maxAttempts: 2,
            step: "PEOPLE SELECTION"
        });

        log("PEOPLE SELECTION", "People selected", {
            company: companyName,
            candidates: candidates.length,
            selected: parsed.selected.length
        });

        return parsed.selected;
    } catch (error) {
        log("PEOPLE SELECTION ERROR", "AI selection failed", {
            company: companyName,
            error: error.message
        });
        return [];
    }
};

// AI PROFILE ANALYSIS — emails, github, portfolio, purpose and angle for one person

export const analyzeProfileWithAI = async ({ person, profile, contact, github, links, websites, jobData, companyName }) => {
    const user = profileAnalysis.buildUser({ person, profile, contact, github, links, websites, jobData, companyName });

    try {
        return await askAI({
            system: profileAnalysis.system,
            user,
            validate: profileAnalysis.validate,
            context: {
                sourceJson: user,
                links: [...new Set([...(links || []), ...(websites || []).map(site => site.url)])]
            },
            buildRetry: profileAnalysis.buildRetry,
            maxAttempts: 2,
            step: "PROFILE AI"
        });
    } catch (error) {
        log("PROFILE AI ERROR", "Profile analysis failed", {
            person: person.name,
            error: error.message
        });
        return null;
    }
};