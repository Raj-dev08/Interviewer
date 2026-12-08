import { Queue } from "bullmq";
import { redis } from "../lib/redis.js";

const jobQueue = new Queue("job", { connection: redis });

export const getJobsProgress = async (req, res) => {
    try {
        const userId = req.headers["x-user-id"];
        const jobs = await jobQueue.getJobs([
            "waiting",
            "active",
            "completed",
            "failed",
            "delayed",
            "paused",
            "waiting-children"
        ]);



        const userJobs = jobs.filter(
            job => job.data?.userId?.toString() === userId
        );

        const formattedJobs = await Promise.all(
            userJobs.map(async (job) => ({
                id: job.id,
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