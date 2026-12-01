"use strict";

const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const result = spawnSync(process.execPath, [
  path.join(root, "node_modules", "c8", "bin", "c8.js"),
  "npm",
  "test",
  ...process.argv.slice(2),
], {
  cwd: root,
  env: { ...process.env, STARTUP_TRACKER_REQUIRE_BROWSER: "1" },
  stdio: "inherit",
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
