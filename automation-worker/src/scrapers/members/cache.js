// Loads and saves temporary company member scraping state in Redis.
import { redis } from "../../lib/redis.js";
import { PEOPLE_CACHE_TTL } from "../../lib/config.js";
import { log } from "../../lib/logger.js";

export const cacheKey = (slug) => `outreach:company-people:${slug}`;

export const loadCache = async (slug) => {
    try {
        const raw = await redis.get(cacheKey(slug));
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        log.error("membersCache.loadCache", error, { slug });
        return null;
    }
};

export const saveCache = async (slug, state) => {
    try {
        await redis.set(cacheKey(slug), JSON.stringify(state), "EX", PEOPLE_CACHE_TTL);
    } catch (error) {
        log.error("membersCache.saveCache", error, { slug });
    }
};
