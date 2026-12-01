import { Worker } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import UserAutomation from "../models/userAutomationData.js";
import Job from "../models/job.model.js";
import { launchProfile, profileExists, waitForLoginState } from "../lib/linkedinBrowser.js";
import {
    JOB_LIMIT,
    SKIP_JOBS,
    SEARCH_PAGE_SIZE,
    MAX_WEBSITE_BATCHES,
    MAX_WEBSITE_DEPTH,
    MAX_WEBSITE_PAGES
} from "../lib/config.js";
import { buildSearchUrl } from "../lib/searchUrl.js";
import { markSessionInvalid } from "../lib/session.js";
import { saveResultsToFile } from "../lib/results.js";
import log from "../lib/logger.js";
import { findJobIds } from "../scrapers/jobDiscovery.js";
import { scrapeJob } from "../scrapers/jobScraper.js";
import { scrapeCompanyPage } from "../scrapers/companyScraper.js";
import { isLinkedInCompanyUrl } from "../lib/urls.js";
import { scrapeAssociatedMembers } from "../scrapers/scrapeMembers.js";

await connectDB();

// DUPLICATE CHECK

const isJobAlreadyScraped = async (jobUrl) => {
    return Boolean(await Job.exists({ link: jobUrl }));
};

// LINKEDIN JOB WORKER

const scrapeJobs = async (userId, searchUrl, job) => {
    const startedAt = Date.now();

    if (!await profileExists(userId)) {
        throw new Error("LinkedIn profile not found. Connect LinkedIn first.");
    }

    let context;

    try {
        context = await launchProfile(userId, { width: 1366, height: 900 });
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

        const jobIds = await findJobIds(page, JOB_LIMIT, SKIP_JOBS, searchUrl);

        if (!jobIds.length) throw new Error("No jobs found in LinkedIn search results.");

        const results = [];
        const skippedJobs = [];
        const failedJobs = [];
        let processed = 0;

        const updateProgress = () => job.updateProgress({
            stage: "scraping",
            percentage: Math.round((processed / jobIds.length) * 100),
            processed,
            total: jobIds.length
        });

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
                    log("JOB", "Skipping already scraped job", { jobId, jobUrl });
                    await updateProgress();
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
                    await updateProgress();
                    continue;
                }

                if (result.companyUrl) {
                    result = await scrapeCompanyPage(page, result.companyUrl, result);
                }
                if (isLinkedInCompanyUrl(result.companyUrl)) {
                    result = await scrapeAssociatedMembers(page, result, result.companyUrl);
                }

                if (result) {
                    result.processingDurationMs = Date.now() - jobStartedAt;
                    results.push(result);
                }

                processed++;

                log("JOB SCRAPER", "Job pipeline completed");

                await updateProgress();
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

                await updateProgress();
            }
        }

        const allEmails = [...new Set(
            results.flatMap(result =>
                (result.data?.emails || [])
                    .map(entry => typeof entry === "string" ? entry : entry?.email)
                    .filter(Boolean)
            )
        )];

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
            totalEmailsFound: allEmails.length,
            allEmails,
            totalWebsitePages: results.reduce((total, result) => total + (result.companyData?.websitePagesVisited || 0), 0),
            totalRedirectsFollowed: results.reduce((total, result) => total + (result.companyData?.websiteRedirects?.length || 0), 0),
            totalWebsiteErrors: results.reduce((total, result) => total + (result.companyData?.websiteErrors?.length || 0), 0),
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
            log("RESULT EXPORT ERROR", "Could not save results file", { error: error.message });
        }

        summary.resultsFile = resultsFile;

        // log("JOB SCRAPER", "Scraping run completed", {
        //     totalFound: summary.totalFound,
        //     totalScraped: summary.totalScraped,
        //     totalSkipped: summary.totalSkipped,
        //     totalFailed: summary.totalFailed,
        //     totalEmailsFound: summary.totalEmailsFound,
        //     totalWebsitePages: summary.totalWebsitePages,
        //     totalRedirectsFollowed: summary.totalRedirectsFollowed,
        //     totalWebsiteErrors: summary.totalWebsiteErrors,
        //     durationMs: summary.durationMs,
        //     resultsFile
        // });

        // Print the entire result, including job descriptions and page content.
        console.log("\n========== COMPLETE SCRAPING RESULTS ==========\n");
        //console.log(JSON.stringify(summary, null, 2));
        console.log("\n========== END SCRAPING RESULTS ==========\n");

        return summary;
    } finally {
        await context.close().catch(error => {
            log("BROWSER ERROR", "Browser close failed", { error: error.message });
        });
    }
};

// BULLMQ WORKER

const jobWorker = new Worker("job", async (job) => {
    if (job.name !== "ScrapeJobs") return;

    const { userId } = job.data;
    const userPref = await UserAutomation.findOne({ userId });

    if (!userPref) throw new Error("User automation preferences not found.");

    if (!userPref?.browserSession?.userConfirmedLogin) {
        throw new Error("LinkedIn is not connected. Connect it from the dashboard first.");
    }

    const searchUrl = buildSearchUrl(userPref.searchPreference || []);

    log("JOB WORKER", "Starting LinkedIn job scraping", {
        userId,
        skip: SKIP_JOBS,
        limit: JOB_LIMIT,
        searchUrl
    });

    const result = await scrapeJobs(userId, searchUrl, job);

    return { success: true, data: result };
}, {
    concurrency: 1,
    connection: redis
});

// SHUTDOWN

const shutdown = async () => {
    await jobWorker.close();
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

console.log("[JOB WORKER] Listening for scraping jobs");
