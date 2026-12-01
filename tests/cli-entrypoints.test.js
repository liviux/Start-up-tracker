"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { dataPaths } = require("../lib/data-root");
const runState = require("../lib/cli/run-state");
const cli = require("../bin/startup-tracker");

const APP_ROOT = path.resolve(__dirname, "..");

function makeHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cli-entry-test-"));
}

async function runCli(argv, { home, fetchImpl = async () => { throw new Error("unexpected network request"); }, openBrowser = () => false } = {}) {
  const out = [];
  const err = [];
  const code = await cli.main(argv, {
    appRoot: APP_ROOT,
    env: { PATH: process.env.PATH, STARTUP_TRACKER_HOME: home, STARTUP_TRACKER_OFFLINE: "1" },
    interactive: false,
    fetchImpl,
    openBrowser,
    out: (line = "") => out.push(String(line)),
    err: (line = "") => err.push(String(line)),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("status JSON names a stopped tracker and its isolated data folder", async () => {
  const home = makeHome();
  try {
    const result = await runCli(["status", "--json"], { home });
    assert.equal(result.code, 3);
    assert.deepEqual(JSON.parse(result.out), {
      state: "stopped",
      url: null,
      pid: null,
      version: null,
      dataFolder: home,
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("open refuses a stopped tracker and opens a running one by its saved address", async () => {
  const home = makeHome();
  try {
    const stopped = await runCli(["open"], { home });
    assert.equal(stopped.code, 1);
    assert.match(stopped.err, /not running/i);

    const paths = dataPaths(home, {});
    const url = "http://127.0.0.1:45678/";
    runState.writeRunState(paths.runDir, { pid: process.pid, port: 45678, url, startedAt: "2026-11-19T00:00:00.000Z", version: "1.2.1" });
    const opened = [];
    const running = await runCli(["open"], {
      home,
      fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, version: "1.2.1", filePath: paths.databaseFile }) }),
      openBrowser: (target) => { opened.push(target); return true; },
    });
    assert.equal(running.code, 0);
    assert.deepEqual(opened, [url]);
    assert.equal(running.out, "");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("logs reports a missing file and tails only the requested lines", async () => {
  const home = makeHome();
  try {
    const missing = await runCli(["logs"], { home });
    assert.equal(missing.code, 0);
    assert.match(missing.out, /No log yet/);

    const logFile = path.join(home, "logs", "server.log");
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, "first\nsecond\nthird\n");
    const tailed = await runCli(["logs", "-n", "2"], { home });
    assert.equal(tailed.code, 0);
    assert.equal(tailed.out, "second\nthird");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("save-port without an explicit port exits as a usage error before starting", async () => {
  const home = makeHome();
  try {
    const result = await runCli(["start", "--save-port"], { home });
    assert.equal(result.code, 2);
    assert.match(result.err, /--save-port needs --port/);
    assert.equal(fs.existsSync(path.join(home, "run", "server.json")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("rollback refuses a source checkout without changing it", async () => {
  const home = makeHome();
  try {
    const result = await runCli(["update", "--rollback"], { home });
    assert.equal(result.code, 1);
    assert.match(result.err, /installer did not create/i);
    assert.ok(fs.existsSync(path.join(APP_ROOT, "server.js")));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
