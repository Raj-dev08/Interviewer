
// BullMQ orchestrator worker that scrapes jobs and runs company and social workers in parallel.
import { Worker, QueueEvents } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import UserAutomation from "../models/userAutomationData.js";
import Job from "../models/job.model.js";
import EmailOutreach from "../models/emailoutreach.model.js";
import SocialOutreach from "../models/socialoutreach.model.js";
import { launchProfile, profileExists, waitForLoginState, saveStorageState } from "../lib/linkedinBrowser.js";
import { JOB_LIMIT, SKIP_JOBS } from "../lib/config.js";
import { buildSearchUrl } from "../lib/searchUrl.js";
import { markSessionInvalid } from "../lib/session.js";
import { normalizeEmailEntries } from "../lib/emails.js";
import { isLinkedInCompanyUrl, normalizeLinkedInCompanyUrl } from "../lib/urls.js";
import { companyQueue } from "../lib/company.queue.js";
import { socialQueue } from "../lib/social.queue.js";
import { log } from "../lib/logger.js";
import { saveErrorSnapshot, dumpResults } from "../lib/errorSnapshot.js";
import { findJobIds } from "../scrapers/jobs/discovery.js";
import { scrapeJob } from "../scrapers/jobs/extract.js";

await connectDB();

const companyEvents = new QueueEvents("company", { connection: redis });
const socialEvents = new QueueEvents("social", { connection: redis });

const multipliers = {
    second: 1, sec: 1, minute: 60, min: 60, hour: 3600, hr: 3600,
    day: 86400, week: 604800, month: 2592000, year: 31536000
};

const isJobAlreadyScraped = async (jobUrl) => Boolean(await Job.exists({ link: jobUrl }));

const parsePostedAt = (value) => {
    if (!value || typeof value !== "string") return null;

    const iso = new Date(value);
    if (!Number.isNaN(iso.getTime())) return iso;

    const match = value.toLowerCase().match(/(\d+)\s+(second|minute|hour|day|week|month|year)s?/);
    if (!match) return null;

    const seconds = Number(match[1]) * multipliers[match[2]];
    return new Date(Date.now() - seconds * 1000);
};

// Persist scraped jobs and their associated outreach data.
const persistResults = async (outputs) => {
    if (!outputs.length) return;

    const jobOps = outputs.map(output => {
        const { emailOutreach, socialOutreach, postedAt, ...fields } = output;
        const filter = fields.link ? { link: fields.link } : { externalJobId: fields.externalJobId };

        fields.postedAt = parsePostedAt(postedAt);

        return { updateOne: { filter, update: { $set: fields }, upsert: true } };
    });

    await Job.bulkWrite(jobOps);

    const links = outputs.map(o => o.link).filter(Boolean);
    const externalIds = outputs.map(o => o.externalJobId).filter(Boolean);

    const jobDocs = await Job.find({
        $or: [
            { link: { $in: links } },
            { externalJobId: { $in: externalIds } }
        ]
    }).select("_id link externalJobId");

    const jobIdByKey = new Map();

    for (const doc of jobDocs) {
        if (doc.link) jobIdByKey.set(`link:${doc.link}`, doc._id);
        if (doc.externalJobId) jobIdByKey.set(`id:${doc.externalJobId}`, doc._id);
    }

    const emailDocs = [];
    const socialDocs = [];
    const touchedJobIds = new Set();

    for (const output of outputs) {
        const jobId = (output.link && jobIdByKey.get(`link:${output.link}`)) || jobIdByKey.get(`id:${output.externalJobId}`);
        if (!jobId) continue;

        touchedJobIds.add(String(jobId));

        for (const e of output.emailOutreach || []) emailDocs.push({ ...e, jobId });
        for (const s of (output.socialOutreach || []).filter(x => x.username)) socialDocs.push({ ...s, jobId });
    }

    const jobObjectIds = [...touchedJobIds]
        .map(id => jobDocs.find(d => String(d._id) === id)?._id)
        .filter(Boolean);

    await Promise.all([
        EmailOutreach.deleteMany({ jobId: { $in: jobObjectIds } }),
        SocialOutreach.deleteMany({ jobId: { $in: jobObjectIds } })
    ]);

    if (emailDocs.length) await EmailOutreach.insertMany(emailDocs);
    if (socialDocs.length) await SocialOutreach.insertMany(socialDocs);
};

// Scrape company information and discover people concurrently.
const runCompanyAndSocial = async ({ userId, result, storageState, onSubtaskComplete = async () => { } }) => {
    const { jobId, companyUrl, data } = result;

    if (!companyUrl) {
        await Promise.all([
            onSubtaskComplete("company", "No company URL available"),
            onSubtaskComplete("social", "No company URL available")
        ]);

        return result;
    }

    await Promise.all([companyEvents.waitUntilReady(), socialEvents.waitUntilReady()]);

    const payload = { userId, jobId, companyUrl, data, storageState };

    const companyTask = companyQueue
        .add("ScrapeCompany", payload)
        .then(queued => queued.waitUntilFinished(companyEvents, 600000));

    const socialTask = isLinkedInCompanyUrl(companyUrl)
        ? socialQueue.add("ScrapeSocial", payload).then(queued => queued.waitUntilFinished(socialEvents, 900000))
        : Promise.resolve({ companySize: null, people: [], emails: [] });

    const [companyRes, socialRes] = await Promise.allSettled([companyTask, socialTask]);

    // Report each completed task independently.
    await Promise.all([
        onSubtaskComplete("company", companyRes.status === "fulfilled" ? "Company scraping completed" : "Company scraping failed"),
        onSubtaskComplete("social", socialRes.status === "fulfilled" ? "People discovery completed" : "People discovery failed")
    ]);

    if (companyRes.status === "rejected") {
        log.error("jobWorker.companyQueue", companyRes.reason, { jobId, url: companyUrl });
    }

    if (socialRes.status === "rejected") {
        log.error("jobWorker.socialQueue", socialRes.reason, { jobId, url: companyUrl });
    }

    const companyData = companyRes.status === "fulfilled" ? companyRes.value : null;
    const socialData = socialRes.status === "fulfilled" ? socialRes.value : null;

    result.website = companyData?.website || null;
    result.companySize = socialData?.companySize || null;
    result.people = socialData?.people || [];

    result.data.emails = normalizeEmailEntries([
        ...(result.data?.emails || []),
        ...(companyData?.emails || []),
        ...(socialData?.emails || [])
    ]);

    return result;
};

// Convert scraper output into the database schema.
const toSchemaOutput = (result) => {
    const data = result.data || {};
    const companyName = data.company || null;
    const jobLink = result.jobUrl || data.jobUrl || null;
    const linkedinCompanyUrl = normalizeLinkedInCompanyUrl(result.companyUrl);

    const emailOutreach = (data.emails || []).map(e => ({
        email: e.email,
        name: e.name ?? null,
        purpose: e.purpose ?? null,
        isFounder: Boolean(e.isFounder),
        angle: e.angle ?? null,
        company: e.company ?? companyName
    }));

    const socialOutreach = (result.people || []).map(p => ({
        platform: p.platform || "linkedin",
        username: p.username || (p.url ? new URL(p.url).pathname.split("/").filter(Boolean).pop() : null),
        name: p.name ?? null,
        headline: p.headline ?? null,
        canMessage: Boolean(p.canMessage),
        email: (Array.isArray(p.emails) ? p.emails : []).map(e => typeof e === "string" ? e : e?.email).filter(Boolean),
        purpose: p.purpose ?? null,
        isFounder: Boolean(p.isFounder),
        angle: p.angle ?? null,
        company: p.company ?? companyName
    }));

    return {
        externalJobId: result.jobId || null,
        title: data.title || null,
        company: companyName,
        companyDetails: {
            website: result.website || null,
            description: null,
            industry: null,
            size: result.companySize || null,
            headquarters: null,
            linkedinUrl: linkedinCompanyUrl
        },
        link: jobLink,
        location: data.location || null,
        workplaceType: data.workplaceType || null,
        employmentType: data.employmentType || null,
        experience: data.experience || null,
        salary: { min: null, max: null, currency: null, raw: data.salary || null },
        description: data.description || null,
        responsibilities: data.responsibilities || [],
        requirements: data.requirements || [],
        bonusQualifications: data.bonusQualifications || [],
        skills: data.skills || [],
        postedAt: data.postedDate || null,
        applicantInfo: data.applicantInfo || null,
        source: {
            platform: "linkedin",
            externalId: result.jobId || null,
            originalUrl: jobLink,
            scrapedAt: new Date().toISOString()
        },
        emailOutreach,
        socialOutreach
    };
};

// Main job scraping process.
const scrapeJobs = async (userId, searchUrl, job) => {
    const startedAt = Date.now();

    log.start({ jobId: job.id });

    if (!await profileExists(userId)) {
        throw new Error("LinkedIn profile not found. Connect LinkedIn first.");
    }

    let context;

    try {
        context = await launchProfile(userId, { width: 1366, height: 900 });
    } catch (error) {
        throw new Error(`Could not open saved browser profile: ${error.message}`);
    }

    let page;

    const results = [];
    const skippedJobs = [];
    const failedJobs = [];

    try {
        page = context.pages()[0] || await context.newPage();

        await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 60000 });

        const status = await waitForLoginState(page, 6);

        if (status !== "connected") {
            const reason = status === "verification_required"
                ? "LinkedIn requires verification. Reconnect from the dashboard."
                : "LinkedIn session expired. Reconnect from the dashboard.";

            await markSessionInvalid(userId, reason);
            throw new Error(reason);
        }

        await page.waitForTimeout(3000);

        const storageState = await context.storageState();
        saveStorageState(userId, storageState);

        // Discover job IDs first.
        const jobIds = await findJobIds(page, JOB_LIMIT, SKIP_JOBS, searchUrl);

        if (!jobIds.length) throw new Error("No jobs found in LinkedIn search results.");

        // Process each discovered job.
        //
        // Each job has 3 tracked units:
        // 1. Job extraction
        // 2. Company scraping
        // 3. Social / people discovery
        //
        // One additional unit is reserved for database persistence.
        const UNITS_PER_JOB = 3;
        const totalUnits = jobIds.length * UNITS_PER_JOB + 1;
        let completedUnits = 0;

        const updateProgress = async (stage, details = {}) => {
            const percentage = Math.min(100, Math.round((completedUnits / totalUnits) * 100));

            await job.updateProgress({
                stage,
                percentage,
                completedUnits,
                totalUnits,
                processed: Math.floor(completedUnits / UNITS_PER_JOB),
                total: jobIds.length,
                ...details
            });
        };

        const advanceProgress = async (stage, details = {}) => {
            completedUnits++;
            await updateProgress(stage, details);
        };

        // Initial progress.
        await updateProgress("starting", { message: `Found ${jobIds.length} jobs. Starting extraction.` });

        // Process each discovered job.
        for (const [index, jobId] of jobIds.entries()) {
            const jobUrl = `https://www.linkedin.com/jobs/view/${jobId}/`;
            let jobUnitsCompleted = 0;

            // Completes one of the three units for this job.
            const completeSubtask = async (stage, message) => {
                jobUnitsCompleted++;

                await advanceProgress(stage, {
                    currentJob: index + 1,
                    currentJobId: jobId,
                    message,
                    jobProgress: Math.round((jobUnitsCompleted / UNITS_PER_JOB) * 100)
                });
            };

            try {
                // Begin extracting job details.
                await updateProgress("job_extraction", {
                    currentJob: index + 1,
                    currentJobId: jobId,
                    message: `Extracting job ${index + 1} of ${jobIds.length}`,
                    jobProgress: 0
                });

                // Skip jobs already present in the database.
                if (await isJobAlreadyScraped(jobUrl)) {
                    skippedJobs.push({ jobId, jobUrl });

                    while (jobUnitsCompleted < UNITS_PER_JOB) {
                        await completeSubtask("skipping", `Job ${index + 1} already scraped`);
                    }

                    continue;
                }

                // Step 1: Extract job details (scrapeJob returns null on failure, so retry inline).
                let result = await scrapeJob(page, jobUrl);
                for (let retry = 1; !result && retry <= 2; retry++) {
                    log.warn("jobWorker.scrapeJob.retry", { jobId, attempt: retry });
                    await page.waitForTimeout(2000).catch(() => { });
                    result = await scrapeJob(page, jobUrl);
                }

                if (!result) {
                    failedJobs.push({ jobId, jobUrl, stage: "job-extraction" });

                    while (jobUnitsCompleted < UNITS_PER_JOB) {
                        await completeSubtask("skipping", `Job ${index + 1} extraction failed`);
                    }

                    continue;
                }

                await completeSubtask("job_extracted", `Extracted ${result.data?.title || "job details"}`);

                log.start({
                    jobId,
                    company: result.data?.company || null,
                    title: result.data?.title || null
                });

                // Steps 2 and 3: Company and social scraping execute concurrently.
                result = await runCompanyAndSocial({
                    userId,
                    result,
                    storageState,
                    onSubtaskComplete: async (stage, message) => {
                        await completeSubtask(stage, message);
                    }
                });

                results.push(toSchemaOutput(result));

            } catch (error) {
                failedJobs.push({ jobId, jobUrl, stage: "job-processing", error: error.message });

                log.error("jobWorker.scrapeJobs", error, { jobId, url: jobUrl });

                await saveErrorSnapshot("jobWorker.scrapeJobs", page, error);

                // Complete the remaining units for this failed job.
                while (jobUnitsCompleted < UNITS_PER_JOB) {
                    await completeSubtask("skipping", `Remaining steps skipped: ${error.message}`);
                }
            }
        }

        // All jobs have been processed. Save results.
        await updateProgress("saving_results", { message: "Saving scraped jobs and outreach data..." });

        try {
            await persistResults(results);
        } catch (error) {
            log.error("jobWorker.persistResults", error, { jobId: job.id });
        }

        // Final progress unit.
        await advanceProgress("completed", {
            message: "Scraping run completed",
            jobProgress: 100
        });

        const durationMs = Date.now() - startedAt;

        log.done({
            jobId: job.id,
            durationMs,
            scraped: results.length,
            failed: failedJobs.length
        });

        //await dumpResults(job.id, results); // Comment out when you no longer need local JSON dumps.

        return {
            success: true,
            userId,
            startedAt: new Date(startedAt).toISOString(),
            completedAt: new Date().toISOString(),
            durationMs,
            totalFound: jobIds.length,
            totalScraped: results.length,
            totalSkipped: skippedJobs.length,
            totalFailed: failedJobs.length,
            jobs: results
        };

    } catch (error) {
        log.error("jobWorker.scrapeJobs", error, { jobId: job.id, url: page?.url?.() || searchUrl });

        if (page) await saveErrorSnapshot("jobWorker.scrapeJobs", page, error);

        // Save whatever finished scraping so a BullMQ retry doesn't lose it.
        if (results.length) {
            try {
                await persistResults(results);
                log.info("jobWorker.partialPersist", { jobId: job.id, saved: results.length });
            } catch (persistError) {
                log.error("jobWorker.persistResults.partial", persistError, { jobId: job.id });
            }
        }

        throw error;

    } finally {
        await context.close().catch(error => {
            log.error("jobWorker.closeContext", error, { jobId: job.id });
        });
    }
};

// BullMQ worker.
const jobWorker = new Worker(
    "job",
    async (job) => {
        if (job.name === "ScrapeJobs") {
            const { userId } = job.data;

            const userPref = await UserAutomation.findOne({ userId });

            if (!userPref) throw new Error("User automation preferences not found.");

            if (!userPref?.browserSession?.userConfirmedLogin) {
                throw new Error("LinkedIn is not connected. Connect it from the dashboard first.");
            }

            const searchUrl = buildSearchUrl(userPref.searchPreference || []);
            const result = await scrapeJobs(userId, searchUrl, job);

            return { success: true, data: result };
        }
    },
    {
        concurrency: 1,
        connection: redis
    }
);

// Graceful shutdown.
const shutdown = async () => {
    await Promise.all([jobWorker.close(), companyEvents.close(), socialEvents.close()]);
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
