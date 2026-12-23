// BullMQ queue for autonomous AI browser agent jobs (free API jobs -> company enrichment).
import { Queue } from "bullmq";
import { redis } from "./redis.js";

export const agentQueue = new Queue("agent", {
    connection: redis,
    defaultJobOptions: {
        // AI calls are costly - let the agent be lenient internally instead of retrying whole jobs.
        attempts: 1,
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 50 }
    }
});
