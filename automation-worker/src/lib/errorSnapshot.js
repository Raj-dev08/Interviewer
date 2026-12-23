// Saves a single debug snapshot on failure and optional run-result dumps for inspection.
import fs from "node:fs/promises";
import path from "node:path";
import { log } from "./logger.js";

const DEBUG_DIR = path.resolve(process.cwd(), "debug");

const writeDebugFile = async (prefix, payload) => {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    const safePrefix = String(prefix || "error").replace(/[^a-z0-9._-]+/gi, "_");
    const filePath = path.join(DEBUG_DIR, `${safePrefix}-${Date.now()}.json`);
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
    return filePath;
};

export const saveErrorSnapshot = async (where, page, error) => {
    try {
        const filePath = await writeDebugFile(where, {
            where,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : null,
            url: page && typeof page.url === "function" ? page.url() : null,
            html: page && typeof page.content === "function"
                ? await page.content().catch(() => null)
                : null
        });
        log.info("errorSnapshot.saveErrorSnapshot", { where, file: filePath });
    } catch (snapshotError) {
        log.error("errorSnapshot.saveErrorSnapshot", snapshotError, { where });
    }
};

export const dumpErrors = async (tag, errors) => {
    try {
        if (!Array.isArray(errors) || !errors.length) return null;
        const filePath = await writeDebugFile(`errors-${tag}`, { tag, count: errors.length, errors });
        log.info("errorSnapshot.dumpErrors", { tag, count: errors.length, file: filePath });
        return filePath;
    } catch (dumpError) {
        log.error("errorSnapshot.dumpErrors", dumpError, { tag });
        return null;
    }
};

export const dumpResults = async (tag, results) => {
    try {
        await fs.mkdir(DEBUG_DIR, { recursive: true });
        const safeTag = String(tag || "results").replace(/[^a-z0-9._-]+/gi, "_");
        const filePath = path.join(DEBUG_DIR, `results-${safeTag}-${Date.now()}.json`);
        await fs.writeFile(filePath, JSON.stringify(results, null, 2), "utf8");
        log.info("errorSnapshot.dumpResults", { file: filePath });
        return filePath;
    } catch (dumpError) {
        log.error("errorSnapshot.dumpResults", dumpError, { tag });
        return null;
    }
};
