// Saves a single debug snapshot on failure and optional run-result dumps for inspection.
import fs from "node:fs/promises";
import path from "node:path";
import { log } from "./logger.js";

const DEBUG_DIR = path.resolve(process.cwd(), "debug");

export const saveErrorSnapshot = async (where, page, error) => {
    try {
        // await fs.mkdir(DEBUG_DIR, { recursive: true });
        // const safeWhere = String(where || "error").replace(/[^a-z0-9._-]+/gi, "_");
        // const filePath = path.join(DEBUG_DIR, `${safeWhere}-${Date.now()}.json`);
        // const payload = {
        //     where,
        //     error: error instanceof Error ? error.message : String(error),
        //     url: page && typeof page.url === "function" ? page.url() : null,
        //     html: page && typeof page.content === "function"
        //         ? await page.content().catch(() => null)
        //         : null
        // };
        // await fs.writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
        log.error(where, error, { error: error.message })
    } catch (snapshotError) {
        log.error("errorSnapshot.saveErrorSnapshot", snapshotError, { where });
    }
};

export const dumpResults = async (jobId, results) => {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    const filePath = path.join(DEBUG_DIR, `results-${jobId}-${Date.now()}.json`);
    await fs.writeFile(filePath, JSON.stringify(results, null, 2), "utf8");
};
