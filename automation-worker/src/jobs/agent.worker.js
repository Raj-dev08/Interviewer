// BullMQ worker: free job-board APIs -> autonomous AI browser agent -> persist company data.
// Lenient everywhere: bad API, dead page, AI nonsense - just skip and keep what was found.
import { Worker } from "bullmq";
import { connectDB } from "../lib/db.js";
import { redis } from "../lib/redis.js";
import UserAutomation from "../models/userAutomationData.js";
import Job from "../models/job.model.js";
import EmailOutreach from "../models/emailoutreach.model.js";
import SocialOutreach from "../models/socialoutreach.model.js";
import { launchEphemeralContext, loadStorageState, profileExists } from "../lib/linkedinBrowser.js";
import { log } from "../lib/logger.js";
import { dumpResults } from "../lib/errorSnapshot.js";
import { runBrowserAgent } from "../scrapers/agent/browserAgent.js";

await connectDB();

const AGENT_JOB_LIMIT = 3;   // AI steps are costly - keep the batch small
const AGENT_MAX_STEPS = 12;  // per job

const FREE_SOURCES = [
    ["remotive", "https://remotive.com/api/remote-jobs?category=software-dev",
        j => ({ id: j.id, title: j.title, company: j.company_name, url: j.url })],
    ["jobicy", "https://jobicy.com/api/v2/remote-jobs?count=10",
        j => ({ id: j.id, title: j.jobTitle, company: j.companyName, url: j.url })],
    ["himalayas", "https://himalayas.app/jobs/api?limit=10",
        j => ({ id: j.id || j.guid || null, title: j.title, company: j.companyName, url: j.applicationLink || j.url || null })]
];

const fetchJson = async (url) => {
    const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        signal: AbortSignal.timeout(20000)
    });
    return res.json();
};

const collectFreeJobs = async () => {
    const jobs = [];

    await Promise.all(FREE_SOURCES.map(async ([source, url, map]) => {
        try {
            const json = await fetchJson(url);
            const items = json?.jobs || json?.data || [];
            for (const item of items) {
                const job = map(item);
                if (job?.url && job?.title) jobs.push({ source, ...job });
            }
            log.info("agentWorker.freeApi", { source, fetched: items.length });
        } catch (error) {
            log.warn("agentWorker.freeApi", { source, error: error.message });
        }
    }));

    return jobs;
};

const getStorageState = async (userId) => {
    try {
        if (!userId || !profileExists(userId)) return null;
        const pref = await UserAutomation.findOne({ userId }).select("browserSession").lean();
        if (!pref?.browserSession?.userConfirmedLogin) return null;
        return loadStorageState(userId);
    } catch {
        return null;
    }
};

// Sanity-check everything the agent harvested before it touches the DB.
// Lenient: drops junk entries, keeps whatever survives.
const EMAIL_OK = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const EMAIL_JUNK = /(^|@|\.)(example\.|test\.|domain\.com|email\.com|yourdomain|sentry|wixpress|wix\.com|godaddy|squarespace|shopify|wordpress|schema)/i;
const BAD_PERSON = /^(company|companies|school|schools|jobs|careers|posts|feed|messaging|notifications|search|in$)/i;
const MAX_EMAILS = 30;
const MAX_PEOPLE = 30;

const validateAgentResult = (agent) => {
    const emails = [...new Set((agent.emails || [])
        .map(e => String(e || "").trim().toLowerCase())
        .filter(e => EMAIL_OK.test(e) && !EMAIL_JUNK.test(e))
    )].slice(0, MAX_EMAILS);

    const linkedinCompany = [...new Set((agent.linkedinCompany || [])
        .map(u => String(u || "").trim())
        .filter(u => /^https?:\/\/([\w.-]+\.)?linkedin\.com\/company\/[^/?#]+/i.test(u))
    )];

    const linkedinPeople = [...new Set((agent.linkedinPeople || [])
        .map(u => String(u || "").trim())
        .filter(u => /^https?:\/\/([\w.-]+\.)?linkedin\.com\/in\/[^/?#]+/i.test(u))
    )];

    const seen = new Set();
    const people = (agent.people || []).filter(p => {
        const username = String(p?.username || "").toLowerCase();
        if (!username || BAD_PERSON.test(username) || seen.has(username)) return false;
        seen.add(username);
        return true;
    }).slice(0, MAX_PEOPLE).map(p => ({
        ...p,
        emails: [...new Set((p.emails || []).map(e => String(e || "").trim().toLowerCase()).filter(e => EMAIL_OK.test(e) && !EMAIL_JUNK.test(e)))]
    }));

    const external = [...new Set((agent.external || [])
        .map(u => String(u || "").trim())
        .filter(u => /^https?:\/\//i.test(u))
    )];

    const website = agent.website && /^https?:\/\//i.test(agent.website) ? agent.website : null;
    const about = typeof agent.about === "string" && agent.about.trim() ? agent.about.slice(0, 2000) : null;

    return { emails, linkedinCompany, linkedinPeople, people, external, website, about };
};

const persistAgentJob = async (job, agent) => {
    if (!job.url) return;

    const jobDoc = await Job.findOneAndUpdate(
        { link: job.url },
        {
            $set: {
                title: job.title || job.company || job.url,
                company: job.company || null,
                link: job.url,
                companyDetails: {
                    website: agent.website || agent.external[0] || null,
                    linkedinUrl: agent.linkedinCompany[0] || null
                },
                description: (agent.about || "").slice(0, 2000) || null,
                source: {
                    platform: `free-${job.source}`,
                    externalId: job.id != null ? String(job.id) : null,
                    originalUrl: job.url,
                    scrapedAt: new Date()
                }
            }
        },
        { upsert: true, new: true }
    );

    const emailDocs = (agent.emails || []).map(email => ({
        email, company: job.company || null, jobId: jobDoc._id
    }));
    const socialDocs = (agent.people || []).filter(p => p.username).map(p => ({
        platform: "linkedin",
        username: p.username,
        name: p.name || null,
        headline: p.headline || (p.text || "").slice(0, 200) || null,
        canMessage: Boolean(p.canMessage),
        email: (p.emails || []).filter(Boolean),
        purpose: null,
        isFounder: Boolean(p.isFounder),
        angle: null,
        company: job.company || null,
        jobId: jobDoc._id
    }));

    await Promise.all([
        EmailOutreach.deleteMany({ jobId: jobDoc._id }),
        SocialOutreach.deleteMany({ jobId: jobDoc._id })
    ]);
    if (emailDocs.length) await EmailOutreach.insertMany(emailDocs);
    if (socialDocs.length) await SocialOutreach.insertMany(socialDocs);
};

const agentWorker = new Worker("agent", async (job) => {
    if (job.name !== "ScrapeFreeJobs") return;

    const { userId } = job.data || {};
    const startedAt = Date.now();
    log.start({ jobId: job.id, userId });

    const jobs = (await collectFreeJobs()).slice(0, AGENT_JOB_LIMIT);
    if (!jobs.length) {
        log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: 0, note: "no free jobs" });
        return { success: true, jobs: [] };
    }

    const storageState = await getStorageState(userId);
    const results = [];

    for (const [i, freeJob] of jobs.entries()) {
        let handle;
        try {
            handle = await launchEphemeralContext(storageState || null, { width: 1366, height: 900 }, { headless: false });
            const page = handle.context.pages()[0] || await handle.context.newPage();

            log.info("agentWorker.job", { progress: `${i + 1}/${jobs.length}`, title: freeJob.title, company: freeJob.company });
            const raw = await runBrowserAgent(page, freeJob, { maxSteps: AGENT_MAX_STEPS });
            const agent = validateAgentResult(raw);

            const dropped = {
                emails: (raw.emails?.length || 0) - agent.emails.length,
                people: (raw.people?.length || 0) - agent.people.length,
                linkedinCompany: (raw.linkedinCompany?.length || 0) - agent.linkedinCompany.length
            };
            if (Object.values(dropped).some(n => n > 0)) {
                log.info("agentWorker.validated", { title: freeJob.title, dropped });
            }

            await persistAgentJob(freeJob, agent).catch(error =>
                log.error("agentWorker.persist", error, { jobId: job.id, url: freeJob.url })
            );

            results.push({ job: freeJob, raw, validated: agent });
            log.info("agentWorker.jobDone", {
                title: freeJob.title,
                emails: agent.emails.length,
                linkedinCompany: agent.linkedinCompany.length,
                people: agent.people.length
            });
        } catch (error) {
            log.error("agentWorker.job", error, { title: freeJob.title, url: freeJob.url });
        } finally {
            await handle?.close().catch(() => { });
        }
    }

    await dumpResults("agent", { jobs: results.map(r => ({ job: r.job, validated: r.validated })) });

    log.done({ jobId: job.id, durationMs: Date.now() - startedAt, scraped: results.length });
    return { success: true, jobs: results };
}, {
    concurrency: 1,
    connection: redis
});

const shutdown = async () => {
    await agentWorker.close();
    process.exit(0);
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
