// Runs OpenAI extraction and selection prompts with validation and retries.
import { openai, AI_MODEL, parseAIJson } from "../lib/ai.js";
import { askMiniAI } from "../lib/mini.ai.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { normalizeWebsiteUrl, normalizePageUrl } from "../lib/urls.js";
import * as jobExtraction from "../prompts/jobExtraction.js";
import * as websiteDiscovery from "../prompts/websiteDiscovery.js";
import * as linkSelection from "../prompts/linkSelection.js";
import * as emailExtraction from "../prompts/websiteEmailExtraction.js";
import * as peopleSelection from "../prompts/peopleSelection.js";
import * as profileAnalysis from "../prompts/profileAnalysis.js";
import * as portfolioPick from "../prompts/portfolioPick.js";
import * as ycLinks from "../prompts/ycLinks.js";
import { log } from "../lib/logger.js";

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
    where = "aiService.askAI"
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
            log.error(where, error, { attempt });
        }
    }

    throw new Error(`AI extraction failed after ${maxAttempts} attempts: ${lastError}`);
};

export const extractJobWithAI = async (pageData) => {
    return askAI({
        system: jobExtraction.system,
        user: jobExtraction.buildUser(pageData),
        validate: jobExtraction.validate,
        context: { pageData },
        buildRetry: jobExtraction.buildRetry,
        maxAttempts: 3,
        where: "aiService.extractJobWithAI"
    });
};

export const discoverCompanyWebsite = async (aboutData, companyName) => {
    const links = aboutData.links.filter(link => Boolean(normalizeWebsiteUrl(link.href)));

    if (!links.length) return null;

    try {
        const parsed = await askAI({
            system: websiteDiscovery.system,
            user: websiteDiscovery.buildUser({ aboutData, companyName, links }),
            maxAttempts: 1,
            where: "aiService.discoverCompanyWebsite"
        });

        if (typeof parsed.website !== "string") return null;

        const matchedLink = links.find(link => link.href === parsed.website);
        if (!matchedLink) return null;

        return normalizeWebsiteUrl(matchedLink.href);
    } catch (error) {
        log.error("aiService.discoverCompanyWebsite", error, { company: companyName });
        return null;
    }
};

export const selectUsefulWebsiteLinks = async ({
    pageData,
    companyName,
    jobData,
    visitedUrls
}) => {
    const candidates = [];

    for (const link of pageData.links || []) {
        const normalizedUrl = normalizePageUrl(link.href);
        if (!normalizedUrl) continue;
        if (visitedUrls.has(normalizedUrl)) continue;

        const parsedUrl = new URL(normalizedUrl);
        if (/\.(pdf|png|jpe?g|gif|svg|webp|zip|rar|docx?|xlsx?|pptx?|mp4|mp3|css|js|xml)$/i.test(parsedUrl.pathname)) continue;

        candidates.push({ text: link.text || "", href: normalizedUrl });
    }

    const uniqueCandidates = [...new Map(candidates.map(link => [link.href, link])).values()];
    if (!uniqueCandidates.length) return [];

    try {
        const parsed = await askAI({
            system: linkSelection.system,
            user: linkSelection.buildUser({ pageData, companyName, jobData, uniqueCandidates }),
            maxAttempts: 1,
            where: "aiService.selectUsefulWebsiteLinks"
        });

        if (!Array.isArray(parsed.urls)) throw new Error("AI response must contain a urls array.");

        const allowedUrls = new Set(uniqueCandidates.map(link => link.href));

        return [...new Set(
            parsed.urls
                .filter(url => typeof url === "string")
                .map(normalizePageUrl)
                .filter(Boolean)
                .filter(url => allowedUrls.has(url))
                .filter(url => !visitedUrls.has(url))
        )].slice(0, 5);
    } catch (error) {
        log.error("aiService.selectUsefulWebsiteLinks", error, { url: pageData.url });
        return [];
    }
};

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
            where: "aiService.extractWebsiteEmailsWithAI"
        });

        return normalizeEmailEntries(
            parsed.emails.map(entry => ({ ...entry, source: "ai" }))
        );
    } catch (error) {
        log.error("aiService.extractWebsiteEmailsWithAI", error, {
            url: pageData.url,
            batch: batchNumber
        });
        return [];
    }
};

// Picks website / LinkedIn company / founder profile URLs from a YC company page's link list.
export const selectYCCompanyLinks = async ({ pageData, companyName }) => {
    const seen = new Set();
    const candidates = [];

    for (const link of pageData.links || []) {
        const href = typeof link?.href === "string" ? link.href : null;
        if (!href || seen.has(href)) continue;
        seen.add(href);
        candidates.push({ text: (link.text || "").slice(0, 120), href });
        if (candidates.length >= 150) break;
    }

    if (!candidates.length) return null;

    const allowed = new Map();
    for (const candidate of candidates) {
        const normalized = normalizeWebsiteUrl(candidate.href);
        if (normalized && !allowed.has(normalized)) allowed.set(normalized, candidate.href);
    }

    try {
        const parsed = await askAI({
            system: ycLinks.system,
            user: ycLinks.buildUser({ pageData, companyName, candidates }),
            maxAttempts: 1,
            where: "aiService.selectYCCompanyLinks"
        });

        const resolve = (value) => {
            if (typeof value !== "string") return null;
            return allowed.get(normalizeWebsiteUrl(value)) || null;
        };

        return {
            website: resolve(parsed.website),
            linkedinCompany: resolve(parsed.linkedinCompany),
            founders: [...new Set(
                (Array.isArray(parsed.founders) ? parsed.founders : [])
                    .map(resolve)
                    .filter(url => url && /linkedin\.com\/in\//i.test(url))
            )]
        };
    } catch (error) {
        log.error("aiService.selectYCCompanyLinks", error, { company: companyName, url: pageData.url });
        return null;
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
            where: "aiService.selectPeopleWithAI"
        });

        return parsed.selected;
    } catch (error) {
        log.error("aiService.selectPeopleWithAI", error, { company: companyName });
        return [];
    }
};

// Mini AI: returns one URL from `links` ({ url, source }) that is the person's portfolio, or null.
export const pickPortfolioWithAI = async ({ person, links }) => {
    if (!links.length) return null;

    const answer = await askMiniAI(portfolioPick.system, portfolioPick.buildUser({ person, links }));
    const picked = (answer || "").replace(/^["'`<]+|["'`>.,]+$/g, "");

    return links.find(link => link.url === picked)?.url || null; // reject anything the AI made up
};

export const analyzeProfileWithAI = async ({ person, profile, contact, github, websites, jobData, companyName }) => {
    const user = profileAnalysis.buildUser({ person, profile, contact, github, websites, jobData, companyName });

    try {
        return await askAI({
            system: profileAnalysis.system,
            user,
            validate: profileAnalysis.validate,
            context: { sourceJson: user },
            buildRetry: profileAnalysis.buildRetry,
            maxAttempts: 2,
            where: "aiService.analyzeProfileWithAI"
        });
    } catch (error) {
        log.error("aiService.analyzeProfileWithAI", error, { person: person.name });
        return null;
    }
};