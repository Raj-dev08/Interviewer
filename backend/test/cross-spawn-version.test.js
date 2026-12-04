import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Security floor for cross-spawn (GHSA-ghv9-86vm-4v8m). Keep the resolved
// frontend lockfile at or above it.
const FIXED_CROSS_SPAWN_VERSION = "7.1.0";

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const lockfilePath = join(repoDir, "frontend", "package-lock.json");

const parseVersion = (value) => value.split(".").map(Number);

const isAtLeast = (actual, minimum) => {
    for (let index = 0; index < minimum.length; index += 1) {
        if (actual[index] > minimum[index]) return true;
        if (actual[index] < minimum[index]) return false;
    }
    return true;
};

test("frontend cross-spawn dependency resolves to a patched version", () => {
    const minimum = parseVersion(FIXED_CROSS_SPAWN_VERSION);
    const lockfile = JSON.parse(readFileSync(lockfilePath, "utf8"));

    let found = false;
    for (const [name, entry] of Object.entries(lockfile.packages)) {
        if (
            name === "node_modules/cross-spawn" ||
            name.endsWith("/node_modules/cross-spawn")
        ) {
            found = true;
            assert.ok(
                isAtLeast(parseVersion(entry.version), minimum),
                `${name} resolves to ${entry.version}, expected >= ${FIXED_CROSS_SPAWN_VERSION}`
            );
        }
    }

    assert.ok(found, "frontend/package-lock.json has no cross-spawn entry");
});
