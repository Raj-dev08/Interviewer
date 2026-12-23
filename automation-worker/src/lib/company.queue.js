// BullMQ queue for parallel company discovery and external website scraping jobs.
import { Queue } from "bullmq";
import { redis } from "./redis.js";

export const companyQueue = new Queue("company", {
    connection: redis,
    defaultJobOptions: {
        attempts: 3,
        backoff: {
            type: "exponential",
            delay: 2000
        },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 100 }
    }
});
