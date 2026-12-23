import { Queue } from "bullmq";
import { redis } from "../lib/redis.js";

const queues = [
    { queue: new Queue("job", { connection: redis }), label: "job" },
    { queue: new Queue("discovery", { connection: redis }), label: "discovery" },
    { queue: new Queue("agent", { connection: redis }), label: "agent" }
];

const states = [
    "waiting",
    "active",
    "completed",
    "failed",
    "delayed",
    "paused",
    "waiting-children"
];

export const getJobsProgress = async (req, res) => {
    try {
        const userId = req.headers["x-user-id"];

        const perQueue = await Promise.all(
            queues.map(async ({ queue, label }) =>
                (await queue.getJobs(states))
                    .filter(job => job.data?.userId?.toString() === userId)
                    .map(job => ({ job, label }))
            )
        );

        const formattedJobs = await Promise.all(
            perQueue.flat().map(async ({ job, label }) => ({
                id: `${label}:${job.id}`,
                queue: label,
                name: job.name,
                state: await job.getState(),
                progress: job.progress,
                result: job.returnvalue ?? null,
                error: job.failedReason || null,
                createdAt: job.timestamp,
                processedAt: job.processedOn || null,
                finishedAt: job.finishedOn || null
            }))
        );

        return res.json({
            total: formattedJobs.length,
            jobs: formattedJobs
        });
    } catch (error) {
        return res.status(500).json({
            error: error.message
        });
    }
};
