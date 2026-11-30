import { Queue } from "bullmq";
import { redis } from "./redis.js";

export const jobQueue = new Queue("job", {
    connection: redis,
    defaultJobOptions: {
        attempts: 3,
        backoff: {
            type: "exponential",
            delay: 1000,
        },
        removeOnComplete:true,
        removeOnFail:true,
    },
});