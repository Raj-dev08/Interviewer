// BullMQ worker that scrapes company details and external websites and returns data without persisting.
import { Worker } from "bullmq";
import { redis } from "../lib/redis.js";
import { launchProfile, launchEphemeralContext } from "../lib/linkedinBrowser.js";
import { log } from "../lib/logger.js";
import { saveErrorSnapshot } from "../lib/errorSnapshot.js";
import { scrapeCompanyPage } from "../scrapers/company/index.js";

const openContext = async (userId, storageState) => {
    if (storageState) return launchEphemeralContext(storageState, { width: 1366, height: 900 });
    const context = await launchProfile(userId, { width: 1366, height: 900 });
    return { context, close: () => context.close() };
};

const companyWorker = new Worker("company", async (job) => {
    if (job.name === "ScrapeCompany") {
        const startedAt = Date.now();
        const { userId, jobId, companyUrl, data, storageState } = job.data;
        log.start({ jobId: job.id, company: data?.company || null, title: data?.title || null });

        if (!companyUrl) {
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 0, failed: 0 });
            return { companyUrl: null, website: null, emails: [] };
        }

        let handle;
        let page;

        try {
            handle = await openContext(userId, storageState);
            page = handle.context.pages()[0] || await handle.context.newPage();

            const result = await scrapeCompanyPage(page, companyUrl, {
                jobId,
                companyUrl,
                data: { ...(data || {}), emails: [] }
            });

            const emails = result?.data?.emails || [];
            log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 1, failed: 0 });
            return { companyUrl, website: result?.website || null, emails };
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
