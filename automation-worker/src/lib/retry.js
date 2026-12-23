// Retries transient failures inline so one bad page/DB blip doesn't fail the whole job.
import { log } from "./logger.js";

const TRANSIENT_PATTERN = /buffering timed out|server selection|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|net::ERR_|ERR_ABORTED|Target (page|context|browser)|has been closed|browser has been closed|Navigation (timeout|failed)|Timeout \d+ms exceeded/i;

export const isTransientError = (error) =>
    TRANSIENT_PATTERN.test(error?.message || String(error));

export const withRetry = async (fn, { attempts = 3, delayMs = 2000, label = "withRetry" } = {}) => {
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await fn(attempt);
        } catch (error) {
            lastError = error;

            if (attempt === attempts || !isTransientError(error)) throw error;

            log.warn(`${label}.retry`, { attempt, attempts, error: error.message });
            await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
        }
    }

    throw lastError;
};
