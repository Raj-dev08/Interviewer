
import { Worker } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import UserAutomation from "../models/userAutomationData.js";
import Job from "../models/job.model.js";
import {
    launchProfile,
    profileExists,
    waitForLoginState
} from "../lib/linkedinBrowser.js";
import OpenAI from "openai";
import fs from "node:fs/promises";
import path from "node:path";

await connectDB();

const openai = new OpenAI({
    apiKey: process.env.AI_API_KEY,
    baseURL: process.env.AI_URL
});

const AI_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

const JOB_LIMIT = 4;
const SKIP_JOBS = 0;
const SEARCH_PAGE_SIZE = 25;

// Website crawling limits
const COMPANY_TEXT_LIMIT = 10000;
const MAX_WEBSITE_BATCHES = 8;
const MAX_WEBSITE_PAGES = 8;
const MAX_WEBSITE_DEPTH = 2;
const WEBSITE_PAGE_WAIT = 1500;

// Result export
const RESULTS_DIRECTORY = path.resolve(process.cwd(), "scraping-results");

const experienceMap = {
    internship: "1",
    entry: "2",
    "entry level": "2",
    associate: "3",
    mid: "4",
    senior: "4",
    director: "5",
    executive: "6"
};

const employmentMap = {
    "Full-time": "F",
    "Part-time": "P",
    Contract: "C",
    Internship: "I",
    Temporary: "T"
};

// LOGGING

const log = (step, message, data = null) => {
    const output = `[${step}] ${message}`;

    if (step.includes("ERROR")) {
        console.error(output, data ?? "");
        return;
    }

    console.log(output, data ?? "");
};

const saveResultsToFile = async (userId, results) => {
    await fs.mkdir(RESULTS_DIRECTORY, { recursive: true });

    const timestamp = new Date()
        .toISOString()
        .replace(/[:.]/g, "-");

    const fileName = `${userId}-${timestamp}.json`;
    const filePath = path.join(RESULTS_DIRECTORY, fileName);

    await fs.writeFile(
        filePath,
        JSON.stringify(results, null, 2),
        "utf8"
    );

    log("RESULT EXPORT", "Complete results saved", {
        filePath,
        fileSizeBytes: Buffer.byteLength(
            JSON.stringify(results),
            "utf8"
        )
    });

    return filePath;
};

// SEARCH URL

const buildSearchUrl = (preferences, start = 0) => {
    const preference = preferences?.[0];
    const params = new URLSearchParams();

    const keywords = [...new Set([
        ...(preference?.role || []),
        ...(preference?.keywords || [])
    ].filter(Boolean))];

    params.set("keywords", keywords.join(" ") || "generic ai");
    params.set("sortBy", "DD");
    params.set("f_TPR", "r604800");

    if (preference?.locations?.length) {
        params.set("location", preference.locations[0]);
    }

    if (preference?.remote) {
        params.set("f_WT", "2");
    }

    const experience = experienceMap[
        String(preference?.experience || "any").toLowerCase().trim()
    ];

    if (experience) {
        params.set("f_E", experience);
    }

    const employmentTypes = (preference?.employmentType || [])
        .map(type => employmentMap[type])
        .filter(Boolean);

    if (employmentTypes.length) {
        params.set("f_JT", employmentTypes.join(","));
    }

    if (start > 0) {
        params.set("start", String(start));
    }

    return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
};

// SESSION MANAGEMENT

const markSessionInvalid = (userId, reason) => UserAutomation.updateOne(
    { userId },
    {
        $set: {
            "browserSession.status": "closed",
            "browserSession.userConfirmedLogin": false,
            "browserSession.lastDisconnectedAt": new Date(),
            "browserSession.lastError": reason
        }
    }
).catch(error => {
    log("SESSION ERROR", "Could not update browser session", {
        userId,
        error: error.message
    });
});

// CLICK-BASED JOB DISCOVERY

const findJobIds = async (
    page,
    limit = JOB_LIMIT,
    skip = SKIP_JOBS,
    searchUrl
) => {
    const collected = new Set();

    const initialOffset =
        Math.floor(skip / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE;

    let pageOffset = initialOffset;
    let skipOnFirstPage = skip % SEARCH_PAGE_SIZE;

    const getPageUrl = (offset) => {
        const url = new URL(searchUrl);

        url.searchParams.delete("currentJobId");

        if (offset > 0) {
            url.searchParams.set("start", String(offset));
        } else {
            url.searchParams.delete("start");
        }

        return url.toString();
    };

    const getClickTargets = async () => {
        return page.evaluate(() => {
            const isVisible = element => {
                const rect = element.getBoundingClientRect();
                const style = window.getComputedStyle(element);

                return (
                    rect.width > 0 &&
                    rect.height > 0 &&
                    style.display !== "none" &&
                    style.visibility !== "hidden"
                );
            };

            const isPostedLabel = element => {
                const text = (element.innerText || "")
                    .replace(/\s+/g, " ")
                    .trim();

                return /^(?:Posted|Reposted)\s+/i.test(text);
            };

            const allElements = [...document.querySelectorAll("body *")];

            const matchingElements = allElements.filter(element =>
                isVisible(element) && isPostedLabel(element)
            );

            const targets = matchingElements.filter(element => {
                return ![...element.children].some(child =>
                    isPostedLabel(child)
                );
            });

            return targets.map((element, index) => {
                const rect = element.getBoundingClientRect();

                return {
                    index,
                    text: (element.innerText || "")
                        .replace(/\s+/g, " ")
                        .trim(),
                    x: Math.round(rect.x),
                    y: Math.round(rect.y),
                    width: Math.round(rect.width),
                    height: Math.round(rect.height)
                };
            });
        });
    };

    const clickTarget = async (index) => {
        return page.evaluate((targetIndex) => {
            const isVisible = element => {
                const rect = element.getBoundingClientRect();
                const style = window.getComputedStyle(element);

                return (
                    rect.width > 0 &&
                    rect.height > 0 &&
                    style.display !== "none" &&
                    style.visibility !== "hidden"
                );
            };

            const isPostedLabel = element => {
                const text = (element.innerText || "")
                    .replace(/\s+/g, " ")
                    .trim();

                return /^(?:Posted|Reposted)\s+/i.test(text);
            };

            const allElements = [...document.querySelectorAll("body *")];

            const matchingElements = allElements.filter(element =>
                isVisible(element) && isPostedLabel(element)
            );

            const targets = matchingElements.filter(element => {
                return ![...element.children].some(child =>
                    isPostedLabel(child)
                );
            });

            const target = targets[targetIndex];

            if (!target) return false;

            target.scrollIntoView({
                behavior: "instant",
                block: "center"
            });

            target.click();

            return true;
        }, index);
    };

    await page.goto(getPageUrl(pageOffset), {
        waitUntil: "domcontentloaded",
        timeout: 60000
    });

    await page.waitForTimeout(3500);

    while (collected.size < limit) {
        const targets = await getClickTargets();

        log("JOB SEARCH", "Rendered click targets found", {
            pageOffset,
            targets: targets.length,
            collected: collected.size,
            target: limit
        });

        if (!targets.length) {
            log("JOB SEARCH", "No Posted/Reposted click targets found", {
                pageOffset,
                url: page.url(),
                title: await page.title()
            });

            break;
        }

        const targetsToProcess = targets.slice(skipOnFirstPage);
        skipOnFirstPage = 0;

        log("JOB SEARCH", "Processing result targets", {
            pageOffset,
            skippedOnPage: targets.length - targetsToProcess.length,
            processing: targetsToProcess.length
        });

        for (const target of targetsToProcess) {
            if (collected.size >= limit) break;

            try {
                const previousJobId = await page.evaluate(() =>
                    new URL(window.location.href)
                        .searchParams.get("currentJobId")
                );

                log("JOB CLICK", "Clicking rendered result element", {
                    label: target.text,
                    index: target.index,
                    position: {
                        x: target.x,
                        y: target.y
                    }
                });

                const clicked = await clickTarget(target.index);

                if (!clicked) {
                    log("JOB CLICK ERROR", "Target disappeared before click", {
                        index: target.index,
                        label: target.text
                    });

                    continue;
                }

                let selectedJobId = null;

                for (let attempt = 0; attempt < 8; attempt++) {
                    await page.waitForTimeout(500);

                    selectedJobId = await page.evaluate(() =>
                        new URL(window.location.href)
                            .searchParams.get("currentJobId")
                    );

                    if (
                        selectedJobId &&
                        selectedJobId !== previousJobId
                    ) {
                        break;
                    }
                }

                if (!selectedJobId) {
                    log("JOB CLICK ERROR", "No currentJobId after click", {
                        label: target.text,
                        url: page.url()
                    });

                    continue;
                }

                if (selectedJobId === previousJobId) {
                    log("JOB CLICK", "Click did not change selected job", {
                        label: target.text,
                        currentJobId: selectedJobId
                    });

                    continue;
                }

                if (collected.has(selectedJobId)) {
                    log("JOB CLICK", "Duplicate selection ignored", {
                        jobId: selectedJobId
                    });

                    continue;
                }

                collected.add(selectedJobId);

                log("JOB CLICK", "Job selected successfully", {
                    label: target.text,
                    jobId: selectedJobId,
                    collected: collected.size,
                    url: page.url()
                });

            } catch (error) {
                log("JOB CLICK ERROR", "Failed to click result", {
                    label: target.text,
                    error: error.message
                });
            }
        }

        if (collected.size >= limit) break;

        pageOffset += SEARCH_PAGE_SIZE;

        log("JOB SEARCH", "Moving to next search page", {
            pageOffset,
            collected: collected.size
        });

        await page.goto(getPageUrl(pageOffset), {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        await page.waitForTimeout(3500);
    }

    const result = [...collected].slice(0, limit);

    log("JOB SEARCH", "Job discovery completed", {
        skipped: skip,
        requested: limit,
        found: result.length,
        ids: result
    });

    return result;
};

// DUPLICATE CHECK

const isJobAlreadyScraped = async (jobUrl) => {
    return Boolean(await Job.exists({ link: jobUrl }));
};

// EMAIL EXTRACTION

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const isValidEmail = email =>
    /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);

const extractEmailsFromText = (value = "") => {
    const normalized = String(value)
        .replace(/\s*(?:\[at\]|\(at\)|\{at\})\s*/gi, "@")
        .replace(/\s+at\s+/gi, "@")
        .replace(/\s*(?:\[dot\]|\(dot\)|\{dot\})\s*/gi, ".")
        .replace(/\s+dot\s+/gi, ".");

    const matches = normalized.match(EMAIL_REGEX) || [];

    return [...new Set(
        matches
            .map(email => email.trim().toLowerCase().replace(/[.,;:)]+$/, ""))
            .filter(isValidEmail)
    )];
};

const normalizeEmails = (emails = []) => [
    ...new Set(
        emails
            .map(email => String(email).trim().toLowerCase())
            .filter(isValidEmail)
    )
];

// URL HELPERS

const isLinkedInCompanyUrl = (value) => {
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase();

        return (
            (hostname === "linkedin.com" || hostname.endsWith(".linkedin.com")) &&
            /^\/company\/[^/]+/.test(url.pathname)
        );
    } catch {
        return false;
    }
};

const normalizeLinkedInCompanyUrl = (value) => {
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase();

        if (
            hostname !== "linkedin.com" &&
            !hostname.endsWith(".linkedin.com")
        ) return null;

        const match = url.pathname.match(/^\/company\/([^/]+)/);

        return match
            ? `https://www.linkedin.com/company/${match[1]}/`
            : null;
    } catch {
        return null;
    }
};

const getLinkedInAboutUrl = (companyUrl) => {
    const canonicalUrl = normalizeLinkedInCompanyUrl(companyUrl);

    return canonicalUrl ? `${canonicalUrl}about/` : null;
};

const normalizeWebsiteUrl = (value) => {
    if (!value) return null;

    try {
        const url = new URL(value);

        if (!["http:", "https:"].includes(url.protocol)) return null;

        const hostname = url.hostname.toLowerCase();

        if (
            hostname === "localhost" ||
            hostname.endsWith(".local") ||
            hostname === "127.0.0.1" ||
            hostname === "0.0.0.0" ||
            hostname === "::1"
        ) return null;

        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
};

const getHostname = (value) => {
    try {
        return new URL(value).hostname.toLowerCase();
    } catch {
        return null;
    }
};

const getRootHostname = (hostname) => {
    if (!hostname) return null;
    return hostname.replace(/^www\./i, "");
};

const isSameWebsiteDomain = (candidateUrl, rootHostname) => {
    const candidateHostname = getHostname(candidateUrl);

    if (!candidateHostname || !rootHostname) return false;

    const candidateRoot = getRootHostname(candidateHostname);
    const websiteRoot = getRootHostname(rootHostname);

    return (
        candidateRoot === websiteRoot ||
        candidateRoot.endsWith(`.${websiteRoot}`)
    );
};

const normalizePageUrl = (value) => {
    const normalized = normalizeWebsiteUrl(value);

    if (!normalized) return null;

    try {
        const url = new URL(normalized);

        const trackingParams = [
            "utm_source",
            "utm_medium",
            "utm_campaign",
            "utm_term",
            "utm_content",
            "fbclid",
            "gclid"
        ];

        for (const param of trackingParams) {
            url.searchParams.delete(param);
        }

        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
};

// JOB PAGE EXTRACTION

const extractJobPageData = async (page) => page.evaluate(() => {
    const links = [...document.querySelectorAll("a[href]")]
        .map(anchor => ({
            text: anchor.innerText.trim(),
            href: anchor.href
        }))
        .filter(link => link.href);

    const main = document.querySelector("main");
    const pageText = main?.innerText || document.body.innerText;

    const companyLinks = links.filter(link =>
        link.href.includes("linkedin.com/company/")
    );

    return {
        pageTitle: document.title,
        jobUrl: location.href,
        pageText,
        links,
        companyLinks
    };
});

// AI JOB EXTRACTION

const extractJobWithAI = async (pageData) => {
    const systemPrompt = `
You are a strict job listing data extraction system.

Extract job information from the provided LinkedIn page data.

Rules:
- Only use information explicitly present in the input.
- Never invent or guess information.
- Ignore navigation, advertisements, recommendations and unrelated jobs.
- Extract the complete job description.
- Extract responsibilities, requirements, bonus qualifications and skills.
- Only return emails present in the supplied page data.
- Extract the company's LinkedIn URL from companyLinks.
- companyUrl MUST exactly match the supplied href.
- Never construct, modify or invent companyUrl.
- If no company link exists, return null.
- If no relevant email exists, return [].
- Missing string fields must be null.
- Missing array fields must be [].
- Return valid JSON only. No markdown or explanations.

Required JSON structure:
{
    "title": null,
    "company": null,
    "companyUrl": null,
    "jobUrl": null,
    "location": null,
    "workplaceType": null,
    "employmentType": null,
    "experience": null,
    "salary": null,
    "postedDate": null,
    "applicantInfo": null,
    "emails": [],
    "description": null,
    "responsibilities": [],
    "requirements": [],
    "bonusQualifications": [],
    "skills": []
}
`;

    const stringFields = [
        "title", "company", "companyUrl", "jobUrl", "location",
        "workplaceType", "employmentType", "experience", "salary",
        "postedDate", "applicantInfo", "description"
    ];

    const arrayFields = [
        "emails", "responsibilities", "requirements",
        "bonusQualifications", "skills"
    ];

    const companyHrefs = (pageData.companyLinks || [])
        .map(link => link.href);

    const emailCandidates = new Set(
        extractEmailsFromText(JSON.stringify(pageData))
    );

    const validateResult = (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            throw new Error("Root response must be a JSON object.");
        }

        const expectedFields = [...stringFields, ...arrayFields];
        const missing = expectedFields.filter(field => !(field in data));
        const unexpected = Object.keys(data).filter(
            field => !expectedFields.includes(field)
        );

        if (missing.length) {
            throw new Error(`Missing fields: ${missing.join(", ")}`);
        }

        if (unexpected.length) {
            throw new Error(`Unexpected fields: ${unexpected.join(", ")}`);
        }

        for (const field of stringFields) {
            if (data[field] !== null && typeof data[field] !== "string") {
                throw new Error(`Invalid string field: ${field}`);
            }
        }

        for (const field of arrayFields) {
            if (!Array.isArray(data[field])) {
                throw new Error(`Field "${field}" must be an array.`);
            }

            if (!data[field].every(item => typeof item === "string")) {
                throw new Error(`Field "${field}" contains non-string values.`);
            }
        }

        if (data.companyUrl !== null && !companyHrefs.includes(data.companyUrl)) {
            throw new Error("companyUrl does not match a supplied company link.");
        }

        if (data.jobUrl !== null && data.jobUrl !== pageData.jobUrl) {
            throw new Error("jobUrl does not match the scraped URL.");
        }

        for (const email of data.emails) {
            if (!isValidEmail(email)) {
                throw new Error(`Invalid email format: ${email}`);
            }

            if (!emailCandidates.has(email.toLowerCase())) {
                throw new Error(`Email not found in source: ${email}`);
            }
        }
    };

    let lastError;
    let previousOutput;

    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const messages = [
                { role: "system", content: systemPrompt },
                { role: "user", content: JSON.stringify(pageData) }
            ];

            if (attempt > 1) {
                messages.push({
                    role: "user",
                    content: `
Your previous response failed validation.

Validation error: ${lastError}

Previous response:
${previousOutput || "No response available"}

Correct the response using the original page data.
Return valid JSON only.
Include every required field.
Use null for missing strings and [] for missing arrays.
Do not invent information or add extra fields.
`
                });
            }

            const decision = await openai.chat.completions.create({
                model: AI_MODEL,
                messages,
                temperature: 0.1
            });

            const content = decision.choices[0]?.message?.content;

            if (!content) throw new Error("AI returned an empty response.");

            previousOutput = content;

            const cleaned = content
                .replace(/^```(?:json)?\s*/i, "")
                .replace(/\s*```$/, "")
                .trim();

            const result = JSON.parse(cleaned);

            validateResult(result);

            log("JOB AI", "Job data extracted", {
                title: result.title,
                company: result.company
            });

            return result;
        } catch (error) {
            lastError = error.message;

            log("JOB AI ERROR", "Extraction attempt failed", {
                attempt,
                error: error.message
            });
        }
    }

    throw new Error(`AI extraction failed after 3 attempts: ${lastError}`);
};

// REUSABLE PAGE EXTRACTION

const scrapePageContent = async (page, url = null) => {
    await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
    }).catch(() => {});

    await page.waitForTimeout(WEBSITE_PAGE_WAIT);

    const pageData = await page.evaluate(() => {
        const links = [...document.querySelectorAll("a[href]")]
            .map(anchor => ({
                text: (
                    anchor.innerText ||
                    anchor.getAttribute("aria-label") ||
                    anchor.getAttribute("title") ||
                    ""
                ).trim(),
                href: anchor.href
            }))
            .filter(link => link.href);

        return {
            url: location.href,
            title: document.title,
            text: document.body?.innerText || "",
            links
        };
    });

    const emailSources = [
        pageData.text,
        ...pageData.links.map(link => {
            let href = link.href;

            try {
                href = decodeURIComponent(href);
            } catch {}

            return `${link.text} ${href}`;
        })
    ];

    const emailCandidates = normalizeEmails(
        emailSources.flatMap(extractEmailsFromText)
    );

    return {
        requestedUrl: url,
        url: pageData.url,
        title: pageData.title,
        text: pageData.text,
        links: pageData.links,
        emailCandidates,
        scrapedAt: new Date().toISOString()
    };
};

// BOTTOM-FIRST TEXT BATCHING

const createBottomFirstBatches = (
    text,
    batchSize = COMPANY_TEXT_LIMIT
) => {
    if (!text) return [];

    const batches = [];

    for (let end = text.length; end > 0;) {
        const start = Math.max(0, end - batchSize);
        batches.push(text.slice(start, end));
        end = start;
    }

    return batches;
};

// AI JSON HELPER

const parseAIJson = (content) => {
    if (!content) throw new Error("AI returned an empty response.");

    const cleaned = content
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

    return JSON.parse(cleaned);
};

// LINKEDIN ABOUT PAGE WEBSITE DISCOVERY

const discoverCompanyWebsite = async (aboutData, companyName) => {
    const links = aboutData.links.filter(link => {
        const url = normalizeWebsiteUrl(link.href);

        if (!url) return false;

        const hostname = getHostname(url);

        return (
            hostname !== "linkedin.com" &&
            !hostname.endsWith(".linkedin.com")
        );
    });

    if (!links.length) return null;

    log("WEBSITE DISCOVERY", "Evaluating LinkedIn About page links", {
        company: companyName,
        linksFound: links.length
    });

    const prompt = `
Identify the official website of this company using its LinkedIn About page.

Company:
${companyName || "Unknown"}

About page content:
${aboutData.text.slice(0, 18000)}

Available links:
${JSON.stringify(links)}

Rules:
- Identify the company's official website.
- Prefer the company's own domain.
- Do not select social media profiles, directories, job portals, news sites or unrelated links.
- Only select an exact href from the supplied links.
- Never construct or guess a URL.
- Return null if no clear official website exists.

Return JSON only:
{
    "website": null
}
`;

    try {
        const response = await openai.chat.completions.create({
            model: AI_MODEL,
            temperature: 0.1,
            messages: [
                {
                    role: "system",
                    content: "Identify official company websites using only supplied links. Never invent URLs."
                },
                { role: "user", content: prompt }
            ]
        });

        const parsed = parseAIJson(
            response.choices[0]?.message?.content
        );

        if (typeof parsed.website !== "string") return null;

        const matchedLink = links.find(
            link => link.href === parsed.website
        );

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

const selectUsefulWebsiteLinks = async ({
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

        if (/\.(pdf|png|jpe?g|gif|svg|webp|zip|rar|docx?|xlsx?|pptx?|mp4|mp3|css|js|xml)$/i.test(parsedUrl.pathname)) {
            continue;
        }

        candidates.push({
            text: link.text || "",
            href: normalizedUrl
        });
    }

    const uniqueCandidates = [
        ...new Map(candidates.map(link => [link.href, link])).values()
    ];

    if (!uniqueCandidates.length) return [];

    log("WEBSITE CRAWLER", "Evaluating website links", {
        page: pageData.url,
        links: uniqueCandidates.length
    });

    const prompt = `
You are deciding which pages of a company's official website are worth visiting to discover useful company contact emails.

Company:
${companyName || "Unknown"}

Job title:
${jobData?.title || "Unknown"}

Current page:
${pageData.url}

Current page title:
${pageData.title}

Current page content:
${pageData.text.slice(0, 12000)}

Available links:
${JSON.stringify(uniqueCandidates)}

Select pages likely to contain company contact emails.

Prioritize:
- Contact and contact-us pages
- Careers, jobs, recruitment and hiring pages
- About and company information pages
- Team and leadership pages
- HR and recruitment pages
- Support and customer service pages
- Press and media contact pages
- Locations and office pages

Avoid:
- Blog articles and news posts
- Product pages
- Documentation
- Login, signup and account pages
- Shopping/cart/checkout pages
- Privacy policy and terms pages
- Social media links
- External websites
- Duplicate or irrelevant pages
- Investor relations and investor pages
- Company directories and unrelated company listings

Only select exact URLs from the supplied links.
Select at most 5 links.
Return an empty array if nothing is useful.

Return JSON only:
{
    "urls": []
}
`;

    try {
        const response = await openai.chat.completions.create({
            model: AI_MODEL,
            temperature: 0.1,
            messages: [
                {
                    role: "system",
                    content: "Choose useful company contact pages. Never invent URLs. Return valid JSON."
                },
                { role: "user", content: prompt }
            ]
        });

        const parsed = parseAIJson(
            response.choices[0]?.message?.content
        );

        if (!Array.isArray(parsed.urls)) {
            throw new Error("AI response must contain a urls array.");
        }

        const allowedUrls = new Set(
            uniqueCandidates.map(link => link.href)
        );

        const selectedUrls = [
            ...new Set(
                parsed.urls
                    .filter(url => typeof url === "string")
                    .map(normalizePageUrl)
                    .filter(Boolean)
                    .filter(url => allowedUrls.has(url))
                    .filter(url => isSameWebsiteDomain(url, rootHostname))
                    .filter(url => !visitedUrls.has(url))
            )
        ].slice(0, 5);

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

const extractWebsiteEmailsWithAI = async ({
    pageData,
    batch,
    batchNumber,
    totalBatches,
    jobData
}) => {
    const candidates = new Set(pageData.emailCandidates || []);

    if (!candidates.size) return [];

    const prompt = `
You are extracting genuine company contact emails from an official company website.

Company:
${jobData?.company || "Unknown"}

Job title:
${jobData?.title || "Unknown"}

Website:
${pageData.url}

Page title:
${pageData.title}

This is batch ${batchNumber} of ${totalBatches}.
Batches are ordered from the bottom of the page towards the top.

Website content:
${batch}

Available email candidates extracted from the ENTIRE page, including href attributes:
${JSON.stringify([...candidates])}

Rules:
- Select emails that belong to the company or its official contact channels.
- Prefer careers, recruitment, HR, hiring, contact, support and general business emails.
- Use surrounding content to determine relevance.
- Do not invent or guess email addresses.
- Only return exact addresses from the supplied candidates.
- Ignore unrelated personal emails where possible.
- If no relevant emails exist in this batch, return [].

Return JSON only:
{
    "emails": []
}
`;

    try {
        const response = await openai.chat.completions.create({
            model: AI_MODEL,
            temperature: 0.1,
            messages: [
                {
                    role: "system",
                    content: "Extract only source-backed company contact emails. Never invent addresses."
                },
                { role: "user", content: prompt }
            ]
        });

        const parsed = parseAIJson(
            response.choices[0]?.message?.content
        );

        if (!Array.isArray(parsed.emails)) {
            throw new Error("AI response does not contain an emails array.");
        }

        return normalizeEmails(
            parsed.emails.filter(email =>
                candidates.has(String(email).trim().toLowerCase())
            )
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

// EXTRACT EMAILS FROM ONE WEBSITE PAGE

const extractEmailsFromWebsitePage = async (pageData, jobData) => {
    const patternEmails = normalizeEmails(pageData.emailCandidates || []);

    const allBatches = createBottomFirstBatches(pageData.text);
    const batches = allBatches.slice(0, MAX_WEBSITE_BATCHES);

    const aiEmails = new Set();

    for (let index = 0; index < batches.length; index++) {
        const emails = await extractWebsiteEmailsWithAI({
            pageData,
            batch: batches[index],
            batchNumber: index + 1,
            totalBatches: batches.length,
            jobData
        });

        for (const email of emails) aiEmails.add(email);
    }

    return {
        patternEmails,
        aiEmails: [...aiEmails],
        finalEmails: normalizeEmails([
            ...patternEmails,
            ...aiEmails
        ]),
        batchesProcessed: batches.length
    };
};

// RECURSIVE WEBSITE SCRAPER
// Redirects are followed. The final destination becomes the new crawl domain.

const scrapeExternalCompanyWebsite = async (page, websiteUrl, result) => {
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
    const websitePatternEmails = new Set();
    const websiteAIEmails = new Set();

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

            if (!resolvedUrl) {
                throw new Error(`Invalid redirect destination: ${pageData.url}`);
            }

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

            const extraction = await extractEmailsFromWebsitePage(
                pageData,
                result.data
            );

            for (const email of extraction.patternEmails) {
                websitePatternEmails.add(email);
            }

            for (const email of extraction.aiEmails) {
                websiteAIEmails.add(email);
            }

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
                if (visitedUrls.has(selectedUrl) || queuedUrls.has(selectedUrl)) {
                    continue;
                }

                if (queue.length + pages.length >= MAX_WEBSITE_PAGES) {
                    break;
                }

                queuedUrls.add(selectedUrl);

                queue.push({
                    url: selectedUrl,
                    depth: current.depth + 1
                });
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

    result.data.emails = normalizeEmails([
        ...(result.data.emails || []),
        ...websitePatternEmails,
        ...websiteAIEmails
    ]);

    const finalPatternEmails = [...websitePatternEmails];
    const finalAIEmails = [...websiteAIEmails];

    result.companyData = {
        ...(result.companyData || {}),
        website,
        finalWebsiteHostname: rootHostname,
        websiteTitle: pages[0]?.title || null,
        websitePages: pages,
        websitePagesVisited: pages.length,
        websiteLinksFound: pages.reduce(
            (total, pageData) => total + pageData.links.length,
            0
        ),
        websitePatternEmails: finalPatternEmails,
        websiteAIEmails: finalAIEmails,
        websiteBatchesProcessed: pages.reduce(
            (total, pageData) => total + pageData.batchesProcessed,
            0
        ),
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

// COMPANY DISCOVERY FLOW

const scrapeCompanyPage = async (page, companyUrl, result) => {
    const startedAt = Date.now();

    if (!result || !companyUrl) return result;

    const isLinkedIn = isLinkedInCompanyUrl(companyUrl);

    log("COMPANY SCRAPER", "Starting company discovery", {
        company: result.data?.company,
        companyUrl,
        isLinkedIn
    });

    if (!isLinkedIn) {
        return scrapeExternalCompanyWebsite(page, companyUrl, result);
    }

    const companyBaseUrl = normalizeLinkedInCompanyUrl(companyUrl);
    const aboutUrl = getLinkedInAboutUrl(companyUrl);

    if (!companyBaseUrl || !aboutUrl) {
        log("COMPANY SCRAPER ERROR", "Could not normalize LinkedIn company URL", {
            companyUrl
        });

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

        const linkedinEmails = normalizeEmails([
            ...companyPageEmails,
            ...aboutEmails
        ]);

        let discoveredWebsite = null;

        if (aboutData) {
            discoveredWebsite = await discoverCompanyWebsite(
                aboutData,
                result.data?.company
            );
        }

        result.data.emails = normalizeEmails([
            ...(result.data.emails || []),
            ...linkedinEmails
        ]);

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
            result = await scrapeExternalCompanyWebsite(
                page,
                discoveredWebsite,
                result
            );
        } else {
            log("COMPANY SCRAPER", "No external website discovered", {
                company: result.data?.company
            });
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

// SINGLE JOB SCRAPER

const scrapeJob = async (page, jobUrl) => {
    const startedAt = Date.now();

    try {
        log("JOB", "Opening job page", { jobUrl });

        await page.goto(jobUrl, {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        await page.waitForTimeout(4000);

        const pageData = await extractJobPageData(page);

        if (!pageData.pageText?.trim()) {
            throw new Error("No visible job page text found.");
        }

        const jobData = await extractJobWithAI(pageData);
        const jobId = jobUrl.match(/\/jobs\/view\/(\d+)/)?.[1];

        if (!jobId) {
            throw new Error("Could not extract job ID from URL.");
        }

        const result = {
            jobId,
            jobUrl,
            companyUrl: jobData.companyUrl,
            data: jobData,
            scrapedAt: new Date().toISOString()
        };

        log("JOB", "Job scraping completed", {
            jobId,
            title: jobData.title,
            company: jobData.company,
            companyUrl: jobData.companyUrl,
            durationMs: Date.now() - startedAt
        });

        return result;
    } catch (error) {
        log("JOB ERROR", "Job scraping failed", {
            jobUrl,
            error: error.message,
            durationMs: Date.now() - startedAt
        });

        return null;
    }
};

// LINKEDIN JOB WORKER

const scrapeJobs = async (userId, searchUrl, job) => {
    const startedAt = Date.now();

    if (!await profileExists(userId)) {
        throw new Error("LinkedIn profile not found. Connect LinkedIn first.");
    }

    let context;

    try {
        context = await launchProfile(userId, {
            width: 1366,
            height: 900
        });
    } catch (error) {
        throw new Error(`Could not open saved browser profile: ${error.message}`);
    }

    try {
        const page = context.pages()[0] || await context.newPage();

        await page.goto(searchUrl, {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        const status = await waitForLoginState(page, 6);

        if (status !== "connected") {
            const reason = status === "verification_required"
                ? "LinkedIn requires verification. Reconnect from the dashboard."
                : "LinkedIn session expired. Reconnect from the dashboard.";

            await markSessionInvalid(userId, reason);
            throw new Error(reason);
        }

        await page.waitForTimeout(3000);

        const jobIds = await findJobIds(
            page,
            JOB_LIMIT,
            SKIP_JOBS,
            searchUrl
        );

        if (!jobIds.length) {
            throw new Error("No jobs found in LinkedIn search results.");
        }

        const results = [];
        const skippedJobs = [];
        const failedJobs = [];

        let processed = 0;

        for (const jobId of jobIds) {
            const jobStartedAt = Date.now();
            const jobUrl = `https://www.linkedin.com/jobs/view/${jobId}/`;

            try {
                if (await isJobAlreadyScraped(jobUrl)) {
                    skippedJobs.push({
                        jobId,
                        jobUrl,
                        reason: "Already exists in Job collection",
                        skippedAt: new Date().toISOString()
                    });

                    processed++;

                    log("JOB", "Skipping already scraped job", {
                        jobId,
                        jobUrl
                    });

                    await job.updateProgress({
                        stage: "scraping",
                        percentage: Math.round((processed / jobIds.length) * 100),
                        processed,
                        total: jobIds.length
                    });

                    continue;
                }

                let result = await scrapeJob(page, jobUrl);

                if (!result) {
                    failedJobs.push({
                        jobId,
                        jobUrl,
                        stage: "job-extraction",
                        error: "Job scraper returned null",
                        failedAt: new Date().toISOString()
                    });

                    processed++;

                    await job.updateProgress({
                        stage: "scraping",
                        percentage: Math.round((processed / jobIds.length) * 100),
                        processed,
                        total: jobIds.length
                    });

                    continue;
                }

                if (result.companyUrl) {
                    result = await scrapeCompanyPage(
                        page,
                        result.companyUrl,
                        result
                    );
                }

                if (result) {
                    result.processingDurationMs = Date.now() - jobStartedAt;
                    results.push(result);
                }

                processed++;

                log("JOB SCRAPER", "Job pipeline completed", {
                    jobId,
                    title: result?.data?.title,
                    company: result?.data?.company,
                    emails: result?.data?.emails,
                    companyWebsite: result?.companyData?.website || null,
                    websitePages: result?.companyData?.websitePagesVisited || 0,
                    redirects: result?.companyData?.websiteRedirects?.length || 0
                });

                await job.updateProgress({
                    stage: "scraping",
                    percentage: Math.round((processed / jobIds.length) * 100),
                    processed,
                    total: jobIds.length
                });
            } catch (error) {
                failedJobs.push({
                    jobId,
                    jobUrl,
                    stage: "job-processing",
                    error: error.message,
                    failedAt: new Date().toISOString()
                });

                processed++;

                log("JOB LOOP ERROR", "Job processing failed", {
                    jobId,
                    jobUrl,
                    error: error.message,
                    durationMs: Date.now() - jobStartedAt
                });

                await job.updateProgress({
                    stage: "scraping",
                    percentage: Math.round((processed / jobIds.length) * 100),
                    processed,
                    total: jobIds.length
                });
            }
        }

        const summary = {
            success: true,
            userId,
            searchUrl,
            configuration: {
                jobLimit: JOB_LIMIT,
                skipJobs: SKIP_JOBS,
                searchPageSize: SEARCH_PAGE_SIZE,
                maxWebsitePages: MAX_WEBSITE_PAGES,
                maxWebsiteDepth: MAX_WEBSITE_DEPTH,
                maxWebsiteBatches: MAX_WEBSITE_BATCHES
            },
            startedAt: new Date(startedAt).toISOString(),
            completedAt: new Date().toISOString(),
            totalFound: jobIds.length,
            totalScraped: results.length,
            totalSkipped: skippedJobs.length,
            totalFailed: failedJobs.length,
            totalEmailsFound: [
                ...new Set(
                    results.flatMap(result => result.data?.emails || [])
                )
            ].length,
            allEmails: [
                ...new Set(
                    results.flatMap(result => result.data?.emails || [])
                )
            ],
            totalWebsitePages: results.reduce(
                (total, result) =>
                    total + (result.companyData?.websitePagesVisited || 0),
                0
            ),
            totalRedirectsFollowed: results.reduce(
                (total, result) =>
                    total + (result.companyData?.websiteRedirects?.length || 0),
                0
            ),
            totalWebsiteErrors: results.reduce(
                (total, result) =>
                    total + (result.companyData?.websiteErrors?.length || 0),
                0
            ),
            durationMs: Date.now() - startedAt,
            discoveredJobIds: jobIds,
            skippedJobs,
            failedJobs,
            jobs: results
        };

        // Save complete results to disk.
        let resultsFile = null;

        try {
            resultsFile = await saveResultsToFile(userId, summary);
        } catch (error) {
            log("RESULT EXPORT ERROR", "Could not save results file", {
                error: error.message
            });
        }

        summary.resultsFile = resultsFile;

        log("JOB SCRAPER", "Scraping run completed", {
            totalFound: summary.totalFound,
            totalScraped: summary.totalScraped,
            totalSkipped: summary.totalSkipped,
            totalFailed: summary.totalFailed,
            totalEmailsFound: summary.totalEmailsFound,
            totalWebsitePages: summary.totalWebsitePages,
            totalRedirectsFollowed: summary.totalRedirectsFollowed,
            totalWebsiteErrors: summary.totalWebsiteErrors,
            durationMs: summary.durationMs,
            resultsFile
        });

        // Print the entire result, including job descriptions and page content.
        console.log("\n========== COMPLETE SCRAPING RESULTS ==========\n");
        console.log(JSON.stringify(summary, null, 2));
        console.log("\n========== END SCRAPING RESULTS ==========\n");

        return summary;
    } finally {
        await context.close().catch(error => {
            log("BROWSER ERROR", "Browser close failed", {
                error: error.message
            });
        });
    }
};

// BULLMQ WORKER

const jobWorker = new Worker(
    "job",
    async (job) => {
        if (job.name !== "ScrapeJobs") return;

        const { userId } = job.data;

        const userPref = await UserAutomation.findOne({ userId });

        if (!userPref) {
            throw new Error("User automation preferences not found.");
        }

        if (!userPref?.browserSession?.userConfirmedLogin) {
            throw new Error(
                "LinkedIn is not connected. Connect it from the dashboard first."
            );
        }

        const searchUrl = buildSearchUrl(
            userPref.searchPreference || []
        );

        log("JOB WORKER", "Starting LinkedIn job scraping", {
            userId,
            skip: SKIP_JOBS,
            limit: JOB_LIMIT,
            searchUrl
        });

        const result = await scrapeJobs(
            userId,
            searchUrl,
            job
        );

        return {
            success: true,
            data: result
        };
    },
    {
        concurrency: 1,
        connection: redis
    }
);

// SHUTDOWN

const shutdown = async () => {
    await jobWorker.close();
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

console.log("[JOB WORKER] Listening for scraping jobs");
