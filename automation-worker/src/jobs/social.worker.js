// BullMQ worker that scrapes LinkedIn company members and contact info and returns data without persisting.
import { Worker } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import { launchProfile, launchEphemeralContext } from "../lib/linkedinBrowser.js";
import { isLinkedInCompanyUrl } from "../lib/urls.js";
import { log } from "../lib/logger.js";
import { saveErrorSnapshot } from "../lib/errorSnapshot.js";
import { withRetry } from "../lib/retry.js";
import { scrapeAssociatedMembers } from "../scrapers/members/index.js";

await connectDB();

const openContext = async (userId, storageState) => {
    if (storageState) return launchEphemeralContext(storageState, { width: 1366, height: 900 });
    const context = await launchProfile(userId, { width: 1366, height: 900 });
    return { context, close: () => context.close() };
};

const socialWorker = new Worker("social", async (job) => {
    if (job.name === "ScrapeSocial") {
        const startedAt = Date.now();
        const { userId, jobId, companyUrl, data, storageState, skipDbLookup = false, extraPeople = [] } = job.data;
        log.start({ jobId: job.id, company: data?.company || null, title: data?.title || null });

        if (!isLinkedInCompanyUrl(companyUrl)) {
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 0, failed: 0 });
            return { people: [], emails: [] };
        }

        let handle;
        let page;

        try {
            // Each attempt gets a fresh browser context so a dead page/browser can recover.
            const runAttempt = async () => {
                await handle?.close().catch(() => { });
                handle = await openContext(userId, storageState);
                page = handle.context.pages()[0] || await handle.context.newPage();

                return scrapeAssociatedMembers(page, {
                    jobId,
                    companyUrl,
                    data: { ...(data || {}), emails: [] }
                }, companyUrl, { skipDbLookup, extraPeople });
            };

            const result = await withRetry(runAttempt, {
                attempts: 3,
                delayMs: 3000,
                label: "socialWorker.process"
            });

            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 1, failed: 0 });
            return {
                companySize: result?.companySize || null,
                people: result?.people || [],
                emails: result?.data?.emails || []
            };
        } catch (error) {
            log.error("socialWorker.process", error, { jobId, url: companyUrl });
            if (page) await saveErrorSnapshot("socialWorker.process", page, error);
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 0, failed: 1 });
            throw error;
        } finally {
            await handle?.close().catch(error => {
                log.error("socialWorker.closeContext", error, { jobId });
            });
        }
    };


}, {
    concurrency: 1,
    connection: redis
});

const shutdown = async () => {
    await socialWorker.close();
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
