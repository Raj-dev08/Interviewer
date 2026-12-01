import fs from "node:fs/promises";
import path from "node:path";
import log from "./logger.js";

// Result export
const RESULTS_DIRECTORY = path.resolve(process.cwd(), "scraping-results");

export const saveResultsToFile = async (userId, results) => {
    await fs.mkdir(RESULTS_DIRECTORY, { recursive: true });

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `${userId}-${timestamp}.json`;
    const filePath = path.join(RESULTS_DIRECTORY, fileName);

    await fs.writeFile(filePath, JSON.stringify(results, null, 2), "utf8");

    log("RESULT EXPORT", "Complete results saved", {
        filePath,
        fileSizeBytes: Buffer.byteLength(JSON.stringify(results), "utf8")
    });

    return filePath;
};
