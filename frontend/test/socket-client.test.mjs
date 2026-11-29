/**
 * Guard test for the frontend socket.io-client usage.
 *
 * The vendor change named socket_io_client 3.1.6 (the Dart pub package)
 * restoring HttpClientAdapter and OptionBuilder.setHttpClientAdapter() as
 * deprecated shims. This repository does not use the Dart package: the only
 * socket.io-client dependency is the npm `socket.io-client`, whose single
 * call site is `connectSocket()` in frontend/store/useAuth.ts:
 *
 *   io(SOCKET_URL, { transports: ["websocket"], withCredentials: true, query: { userId } })
 *
 * No source change was required for the vendor update, so this test guards
 * the behaviour that must not change: the installed client satisfies the
 * version pinned in package.json, and the exact option shape used by the
 * store is accepted and preserved by the installed client. If the dependency
 * is downgraded or the options contract breaks, this test fails.
 *
 * Runs with Node's built-in test runner, no extra dependencies:
 *   npm test   (node --test test/)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { io } from "socket.io-client";

const require = createRequire(import.meta.url);
const frontendDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Minimal caret-range check: ^X.Y.Z := >=X.Y.Z <(X+1).0.0 */
function satisfiesCaret(version, range) {
  const parse = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1, 4).map(Number);
  const ver = parse(version);
  const base = parse(range.replace(/^\^/, ""));
  if (!ver || !base) return false;
  const [vMaj, vMin, vPat] = ver;
  const [bMaj, bMin, bPat] = base;
  if (vMaj !== bMaj) return false;
  if (vMin !== bMin) return vMin > bMin;
  return vPat >= bPat;
}

test("installed socket.io-client satisfies the version pinned in package.json", () => {
  const manifest = JSON.parse(readFileSync(join(frontendDir, "package.json"), "utf8"));
  const range = manifest.dependencies["socket.io-client"];
  const installed = require("socket.io-client/package.json").version;

  assert.match(range, /^\^\d+\.\d+\.\d+$/, "pin must be a caret range");
  assert.match(installed, /^\d+\.\d+\.\d+$/, "installed version must be a semver release");
  assert.ok(
    satisfiesCaret(installed, range),
    `installed socket.io-client ${installed} does not satisfy the pinned range ${range}`
  );
});

test("io() accepts and preserves the option shape used by frontend/store/useAuth.ts", () => {
  // Mirrors connectSocket() in frontend/store/useAuth.ts with synthetic data.
  // autoConnect: false guarantees no network connection is attempted.
  const socket = io("http://localhost:59999", {
    transports: ["websocket"],
    withCredentials: true,
    query: { userId: "test-user-1" },
    autoConnect: false,
  });

  try {
    assert.deepEqual(socket.io.opts.transports, ["websocket"]);
    assert.equal(socket.io.opts.withCredentials, true);
    assert.deepEqual(socket.io.opts.query, { userId: "test-user-1" });
    assert.equal(typeof socket.io.open, "function", "manager exposes the connect API");
  } finally {
    // Never connected (autoConnect: false), so disconnecting is a safe no-op cleanup.
    socket.io.disconnect();
  }
});
