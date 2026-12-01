"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const doctor = require("../lib/cli/doctor");
const { dataPaths, ensureDataFolders } = require("../lib/data-root");
const { TrackerSqliteStore, GLOBAL_STARTUP_ID } = require("../lib/tracker-sqlite-store");
const { createStartup } = require("../lib/startups");
const runState = require("../lib/cli/run-state");

function tempPaths(t) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "st-doctor-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  return dataPaths(path.join(temporaryRoot, "data-root"), {});
}

function response(body, ok = true) {
  return { ok, json: async () => body };
}

function createDatabase(paths, { startup = false, harness = false } = {}) {
  ensureDataFolders(paths);
  const store = new TrackerSqliteStore(paths.databaseFile);
  try {
    if (startup) createStartup(store, { name: "Temporary Sample" }, { origin: "agent" });
    if (harness) {
      store.replaceSection(GLOBAL_STARTUP_ID, "agentHarnesses", [
        { id: "temporary-agent", name: "Temporary Agent", kind: "custom", command: "echo" },
      ], { origin: "agent" });
    }
  } finally {
    store.close();
  }
}

test("doctor reports Node support and rejects a malformed saved port", async (t) => {
  const paths = tempPaths(t);
  assert.equal(doctor.nodeCheck("23.0.0").level, "ok");
  assert.equal(doctor.nodeCheck("22.16.0").level, "ok");
  assert.equal(doctor.nodeCheck("22.15.9").level, "fail");

  fs.mkdirSync(paths.root, { recursive: true });
  fs.writeFileSync(paths.configFile, "{broken");
  const result = await doctor.portCheck({ paths, flags: {}, env: {}, status: { state: "stopped" } });
  assert.equal(result.level, "fail");
  assert.match(result.message, /not valid JSON/);
});

test("port check handles a running tracker, a port override, and dev config isolation", async (t) => {
  const paths = tempPaths(t);
  const running = { state: "running", run: { port: 4123 } };

  assert.deepEqual(await doctor.portCheck({ paths, flags: { port: "4123" }, env: {}, status: running }), {
    name: "Port", level: "ok", message: "4123: this tracker is running on it.",
  });
  const changed = await doctor.portCheck({ paths, flags: { port: "4124" }, env: {}, status: running });
  assert.equal(changed.level, "warn");
  assert.match(changed.message, /old address/);

  const invalid = await doctor.portCheck({ paths, flags: { port: "bad" }, env: {}, status: { state: "stopped" } });
  assert.equal(invalid.level, "fail");
  assert.match(invalid.message, /Not a valid port/);

  fs.mkdirSync(paths.root, { recursive: true });
  fs.writeFileSync(paths.configFile, "{broken");
  const dev = await doctor.portCheck({ paths, flags: { dev: true, port: "0" }, env: {}, status: { state: "stopped" } });
  assert.equal(dev.level, "ok");
  assert.equal(dev.message, "0 is free.");
});

test("port check classifies an occupied loopback port using its health response", async (t) => {
  const paths = tempPaths(t);
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const port = blocker.address().port;
  const check = (filePath) => doctor.portCheck({
    paths,
    flags: { port: String(port) },
    env: {},
    status: { state: "stopped" },
    fetchImpl: async (url) => {
      assert.equal(new URL(url).hostname, "127.0.0.1");
      return response({ ok: true, version: "test", filePath });
    },
  });

  const ours = await check(paths.databaseFile);
  assert.equal(ours.level, "ok");
  assert.match(ours.message, /started without the CLI/);

  const otherTracker = await check(path.join(paths.root, "another.sqlite"));
  assert.equal(otherTracker.level, "fail");
  assert.match(otherTracker.message, /another Startup Tracker/);

  const otherProgram = await doctor.portCheck({
    paths,
    flags: { port: String(port) },
    env: {},
    status: { state: "stopped" },
    fetchImpl: async () => response({}, false),
  });
  assert.equal(otherProgram.level, "fail");
  assert.match(otherProgram.message, /another program/);
});

test("permissions check reports missing and Windows folders, then detects loose POSIX modes", (t) => {
  const paths = tempPaths(t);
  assert.equal(doctor.permissionsCheck(paths).level, "info");
  assert.match(doctor.permissionsCheck(paths, { platform: "win32" }).message, /Not checked on Windows/);

  if (process.platform === "win32") return;
  for (const folder of [paths.root, paths.dataDir, paths.secretsDir, paths.backupDir, paths.mediaDir, paths.logsDir, paths.runDir]) {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.chmodSync(folder, 0o700);
  }
  fs.writeFileSync(paths.tokenFile, "temporary-token", { mode: 0o600 });
  fs.chmodSync(paths.tokenFile, 0o600);
  assert.equal(doctor.permissionsCheck(paths).level, "ok");

  fs.chmodSync(paths.root, 0o750);
  fs.chmodSync(paths.tokenFile, 0o640);
  const loose = doctor.permissionsCheck(paths);
  assert.equal(loose.level, "warn");
  assert.match(loose.message, /expected 700/);
  assert.match(loose.message, /expected 600/);
});

test("database check distinguishes missing, unreadable, and healthy temporary databases", (t) => {
  const paths = tempPaths(t);
  const env = { STARTUP_TRACKER_TEST_RUN: "1" };
  const flags = {};

  const missing = doctor.databaseCheck({ paths, flags, env });
  assert.equal(missing.level, "info");
  assert.match(missing.message, /does not exist yet/);
  assert.equal(fs.existsSync(paths.root), false, "checking a missing database creates no data folder");

  fs.mkdirSync(path.dirname(paths.databaseFile), { recursive: true });
  fs.writeFileSync(paths.databaseFile, "not a SQLite database");
  const unreadable = doctor.databaseCheck({ paths, flags, env });
  assert.equal(unreadable.level, "fail");
  assert.match(unreadable.message, /Restore a backup/);

  fs.rmSync(paths.databaseFile);
  createDatabase(paths, { startup: true });
  const healthy = doctor.databaseCheck({ paths, flags, env });
  assert.equal(healthy.level, "ok");
  assert.match(healthy.message, /integrity ok, 1 startup\(s\), 0 backup\(s\)/);
});

test("agent check stays offline and reports discovered and configured agents", async (t) => {
  const paths = tempPaths(t);
  const registry = require("../lib/agents/registry");
  const originalLoad = registry.loadRegistry;
  const originalDescribe = registry.describeAgents;
  const calls = [];
  registry.loadRegistry = async (options) => {
    calls.push(options);
    return { testRegistry: true };
  };
  registry.describeAgents = (loaded, options) => {
    assert.deepEqual(loaded, { testRegistry: true });
    assert.deepEqual(options, { env: { PATH: "" } });
    return [
      { name: "Found One", installed: true },
      { name: "Missing", installed: false },
      { name: "Found Two", installed: true },
    ];
  };

  try {
    createDatabase(paths, { harness: true });
    const check = await doctor.agentsCheck(paths, { env: { PATH: "" } });
    assert.deepEqual(calls, [{ cacheDir: paths.cacheDir, network: false }]);
    assert.equal(check.level, "info");
    assert.match(check.message, /Found One, Found Two/);
    assert.match(check.message, /1 set up in Settings > AI agents/);
    assert.equal(fs.existsSync(paths.cacheDir), false, "doctor does not create an agent registry cache");
  } finally {
    registry.loadRegistry = originalLoad;
    registry.describeAgents = originalDescribe;
  }
});

test("agent check reports registry read errors without failing doctor", async (t) => {
  const paths = tempPaths(t);
  const registry = require("../lib/agents/registry");
  const originalLoad = registry.loadRegistry;
  registry.loadRegistry = async () => { throw new Error("temporary registry error"); };
  try {
    const check = await doctor.agentsCheck(paths, { env: { PATH: "" } });
    assert.equal(check.level, "info");
    assert.match(check.message, /registry could not be read: temporary registry error/);
  } finally {
    registry.loadRegistry = originalLoad;
  }
});

test("runDoctor uses a matching healthy run file and formats the full diagnosis", async (t) => {
  const paths = tempPaths(t);
  runState.writeRunState(paths.runDir, {
    pid: process.pid,
    port: 4180,
    url: "http://127.0.0.1:4180/",
    startedAt: new Date().toISOString(),
    version: "test",
  });

  const checks = await doctor.runDoctor({
    paths,
    flags: { port: "4180" },
    env: { PATH: "", STARTUP_TRACKER_TEST_RUN: "1" },
    platform: "win32",
    nodeVersion: "22.15.0",
    fetchImpl: async (url) => {
      assert.equal(new URL(url).hostname, "127.0.0.1");
      return response({ ok: true, version: "test", filePath: paths.databaseFile });
    },
  });

  assert.deepEqual(checks.map(({ name, level }) => [name, level]), [
    ["Node.js", "fail"],
    ["Port", "ok"],
    ["Permissions", "info"],
    ["Database", "info"],
    ["AI agents", "info"],
  ]);
  const output = doctor.formatDoctor(checks);
  assert.match(output, /FAIL Node\.js:/);
  assert.match(output, /ok   Port: 4180: this tracker is running on it\./);
  assert.match(output, /1 problem\(s\) found\./);
  assert.equal(doctor.formatDoctor([{ name: "Port", level: "warn", message: "saved address differs" }]),
    "WARN Port: saved address differs\nNo problems found.\n");
});
