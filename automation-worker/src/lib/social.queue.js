// BullMQ queue for parallel LinkedIn company member and outreach scraping jobs.
import { Queue } from "bullmq";
import { redis } from "./redis.js";

export const socialQueue = new Queue("social", {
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
