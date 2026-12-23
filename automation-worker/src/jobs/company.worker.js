// BullMQ worker that scrapes company details and external websites and returns data without persisting.
import { Worker } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import { launchProfile, launchEphemeralContext } from "../lib/linkedinBrowser.js";
import { log } from "../lib/logger.js";
import { saveErrorSnapshot } from "../lib/errorSnapshot.js";
import { withRetry } from "../lib/retry.js";
import { scrapeCompanyPage } from "../scrapers/company/index.js";
import { scrapeLinkedInCompany } from "../scrapers/company/linkedin.js";

await connectDB();

const openContext = async (userId, storageState, publicOnly = false) => {
    if (storageState || publicOnly || !userId) {
        return launchEphemeralContext(storageState || null, { width: 1366, height: 900 }, { headless: Boolean(publicOnly && !storageState) });
    }
    const context = await launchProfile(userId, { width: 1366, height: 900 });
    return { context, close: () => context.close() };
};

const companyWorker = new Worker("company", async (job) => {
    if (job.name === "ScrapeCompany") {
        const startedAt = Date.now();
        const {
            userId,
            jobId,
            companyUrl,
            linkedinUrl = null,
            data,
            storageState,
            publicOnly = false,
            skipDbLookup = false,
            websiteOptions = {},
            linkedinOptions = {}
        } = job.data;
        log.start({ jobId: job.id, company: data?.company || null, title: data?.title || null });

        if (!companyUrl && !linkedinUrl) {
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 0, failed: 0 });
            return { companyUrl: null, website: null, emails: [] };
        }

        let handle;
        let page;

        try {
            // Each attempt gets a fresh browser context so a dead page/browser can recover.
            const runAttempt = async () => {
                await handle?.close().catch(() => { });
                handle = await openContext(userId, storageState, publicOnly);
                page = handle.context.pages()[0] || await handle.context.newPage();

                const targetUrl = companyUrl || linkedinUrl;
                const result = await scrapeCompanyPage(page, targetUrl, {
                    jobId,
                    companyUrl: targetUrl,
                    data: { ...(data || {}), emails: [] }
                }, { skipDbLookup, websiteOptions, linkedinOptions });

                if (linkedinUrl && companyUrl && linkedinUrl !== companyUrl && storageState && !result.linkedinAbout) {
                    const li = await scrapeLinkedInCompany(page, linkedinUrl, data?.company, {
                        ...linkedinOptions,
                        includeAboutDetails: true
                    }).catch(() => null);
                    if (li?.aboutDetails) result.linkedinAbout = li.aboutDetails;
                    if (li?.emails?.length) result.data.emails.push(...li.emails);
                }

                return { targetUrl, result };
            };

            const { targetUrl, result } = await withRetry(runAttempt, {
                attempts: 3,
                delayMs: 3000,
                label: "companyWorker.process"
            });

            const emails = result?.data?.emails || [];
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 1, failed: 0 });
            return {
                companyUrl: targetUrl,
                website: result?.website || null,
                emails,
                linkedinAbout: result?.linkedinAbout || null,
                crawlMeta: result?.crawlMeta || null
            };
        } catch (error) {
            log.error("companyWorker.process", error, { jobId, url: companyUrl });
            if (page) await saveErrorSnapshot("companyWorker.process", page, error);
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 0, failed: 1 });
            throw error;
        } finally {
            await handle?.close().catch(error => {
                log.error("companyWorker.closeContext", error, { jobId });
            });
        }
    }
}, {
    concurrency: 1,
    connection: redis
});

const shutdown = async () => {
    await companyWorker.close();
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
