"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const cli = require("../bin/startup-tracker");
const autostart = require("../lib/cli/autostart");
const doctor = require("../lib/cli/doctor");
const runState = require("../lib/cli/run-state");
const serverProcess = require("../lib/cli/server-process");
const uninstall = require("../lib/cli/uninstall");
const update = require("../lib/cli/update");

function tempDir(t, prefix = "st-cli-command-") {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function appFixture(t, version = "3.2.1") {
  const base = tempDir(t, "st-cli-app-");
  const appRoot = path.join(base, "install", "app");
  fs.mkdirSync(appRoot, { recursive: true });
  fs.writeFileSync(path.join(appRoot, "package.json"), JSON.stringify({ name: "startup-tracker", version }));
  return appRoot;
}

async function runCli(argv, { dataRoot, appRoot, env = {}, interactive = false, ask } = {}) {
  const out = [];
  const err = [];
  const code = await cli.main(argv, {
    appRoot,
    env: {
      STARTUP_TRACKER_HOME: dataRoot,
      STARTUP_TRACKER_TEST_RUN: "1",
      STARTUP_TRACKER_OFFLINE: "1",
      PATH: "",
      ...env,
    },
    interactive,
    ask: ask || (async () => { throw new Error("unexpected prompt"); }),
    fetchImpl: async () => { throw new Error("unexpected network request"); },
    openBrowser: () => { throw new Error("unexpected browser launch"); },
    out: (line = "") => out.push(String(line)),
    err: (line = "") => err.push(String(line)),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function withPatches(entries, callback) {
  const originals = [];
  for (const [target, changes] of entries) {
    for (const [name, replacement] of Object.entries(changes)) {
      originals.push([target, name, target[name]]);
      target[name] = replacement;
    }
  }
  try {
    return await callback();
  } finally {
    for (const [target, name, original] of originals.reverse()) target[name] = original;
  }
}

test("backup and restore forward only temporary data paths and the tool options", async (t) => {
  const dataRoot = tempDir(t, "st-cli-data-");
  const appRoot = appFixture(t);
  const toolsDir = path.join(appRoot, "tools");
  fs.mkdirSync(toolsDir, { recursive: true });
  for (const file of ["backup-sqlite.js", "restore-sqlite.js"]) {
    fs.writeFileSync(path.join(toolsDir, file), [
      '"use strict";',
      'const fs = require("node:fs");',
      'fs.writeFileSync(process.env.CLI_TOOL_CAPTURE, JSON.stringify(process.argv.slice(2)));',
      'process.exitCode = Number(process.env.CLI_TOOL_EXIT || 0);',
    ].join("\n"));
  }
  const capture = path.join(dataRoot, "tool-args.json");

  const backup = await runCli(["backup", "--data-dir", dataRoot, "--label", "before-import"], {
    dataRoot, appRoot, env: { CLI_TOOL_CAPTURE: capture },
  });
  assert.equal(backup.code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(capture, "utf8")), ["--data-dir", dataRoot, "--label", "before-import"]);

  const restore = await runCli(["restore", "--data-dir", dataRoot, "--dev", "--snapshot", "sample-backup", "--startup", "sample"], {
    dataRoot, appRoot, env: { CLI_TOOL_CAPTURE: capture, CLI_TOOL_EXIT: "9" },
  });
  assert.equal(restore.code, 9, "the tool's exit status reaches the command result");
  assert.deepEqual(JSON.parse(fs.readFileSync(capture, "utf8")), ["--data-dir", dataRoot, "--dev", "--snapshot", "sample-backup", "--startup", "sample"]);
});

test("update check uses the current install context and reports tool failures", async (t) => {
  const dataRoot = tempDir(t, "st-cli-data-");
  const appRoot = appFixture(t);
  const calls = [];
  let failure = null;
  await withPatches([[update, {
    runUpdate: async (options) => {
      calls.push(options);
      if (failure) throw failure;
      return 4;
    },
  }]], async () => {
    const result = await runCli(["update", "--check", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(result.code, 4);
    assert.equal(calls[0].layout.installed, true);
    assert.equal(calls[0].paths.root, dataRoot);
    assert.equal(calls[0].pkg.version, "3.2.1");
    assert.equal(calls[0].check, true);

    failure = new Error("mock release lookup failed");
    const failed = await runCli(["update", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(failed.code, 1);
    assert.equal(failed.err, "mock release lookup failed");
  });
});

test("installed update rollback stops, swaps, and restarts through injectable operations", async (t) => {
  const dataRoot = tempDir(t, "st-cli-data-");
  const appRoot = appFixture(t, "3.2.1");
  const events = [];
  const running = { state: "running", run: { pid: 4321, port: 4800 } };

  await withPatches([
    [runState, {
      getServerStatus: async () => { events.push("status"); return running; },
      removeRunState: (runDir, pid) => { events.push(["clear-run-file", runDir, pid]); return true; },
    }],
    [serverProcess, {
      stopProcess: async (pid, options) => { events.push(["stop", pid, options.force]); return { stopped: true, forced: false }; },
      startDetached: async (options) => { events.push(["start", options.appRoot, options.port]); return {}; },
    }],
    [update, {
      rollbackApp: (layout) => events.push(["rollback", layout.appDir]),
    }],
  ], async () => {
    const result = await runCli(["update", "--rollback", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(result.code, 0);
    assert.match(result.out, /Back to the previous version \(3\.2\.1\)/);
    assert.deepEqual(events.map((event) => Array.isArray(event) ? event[0] : event), [
      "status", "status", "stop", "clear-run-file", "rollback", "start",
    ]);
    assert.deepEqual(events.find((event) => Array.isArray(event) && event[0] === "start"), ["start", appRoot, 57322]);
  });
});

test("autostart command sends status, on, and off through its adapter", async (t) => {
  const dataRoot = tempDir(t, "st-cli-data-");
  const appRoot = appFixture(t);
  const plan = { kind: "mock" };
  const received = [];
  await withPatches([[autostart, {
    autostartPlan: (options) => { received.push(["plan", options.dataRoot]); return plan; },
    autostartStatus: (actual) => { assert.equal(actual, plan); received.push(["status"]); return { message: "Mock autostart status" }; },
    enableAutostart: (actual) => { assert.equal(actual, plan); received.push(["on"]); return { ok: true, message: "Mock autostart enabled" }; },
    disableAutostart: (actual) => { assert.equal(actual, plan); received.push(["off"]); return { ok: false, message: "Mock autostart could not be disabled" }; },
  }]], async () => {
    const status = await runCli(["autostart", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(status.code, 0);
    assert.equal(status.out, "Mock autostart status");

    const enabled = await runCli(["autostart", "on", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(enabled.code, 0);
    assert.equal(enabled.out, "Mock autostart enabled");

    const disabled = await runCli(["autostart", "off", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(disabled.code, 1);
    assert.equal(disabled.err, "Mock autostart could not be disabled");
  });
  assert.deepEqual(received.map(([action]) => action), ["plan", "status", "plan", "on", "plan", "off"]);
  assert.ok(received.filter(([action]) => action === "plan").every(([, root]) => root === dataRoot));
});

test("confirmed uninstall forwards the selected paths and flags to the remover", async (t) => {
  const dataRoot = tempDir(t, "st-cli-data-");
  const appRoot = appFixture(t);
  const plan = { kind: "mock" };
  let received;
  await withPatches([
    [autostart, { autostartPlan: () => plan }],
    [uninstall, { runUninstall: async (options) => { received = options; return { purged: false }; } }],
  ], async () => {
    const result = await runCli(["uninstall", "--yes", "--purge-data", "--data-dir", dataRoot], { dataRoot, appRoot });
    assert.equal(result.code, 0);
  });

  assert.equal(received.layout.installed, true);
  assert.equal(received.layout.appDir, appRoot);
  assert.equal(received.paths.root, dataRoot);
  assert.equal(received.purgeData, true);
  assert.equal(received.interactive, false);
  assert.equal(typeof received.stopServer, "function");
  assert.equal(typeof received.disableAutostart, "function");
  assert.equal(typeof received.ask, "function");
});

test("doctor command formats text output and returns failure only for failed checks", async (t) => {
  const dataRoot = tempDir(t, "st-cli-data-");
  const appRoot = appFixture(t);
  const checks = [{ name: "Port", level: "warn", message: "will use the saved address" }];
  const originalWrite = process.stdout.write;
  let written = "";
  await withPatches([[doctor, {
    runDoctor: async (options) => {
      assert.equal(options.paths.root, dataRoot);
      return checks;
    },
    formatDoctor: (actual) => {
      assert.equal(actual, checks);
      return "WARN Port: will use the saved address\nNo problems found.\n";
    },
  }]], async () => {
    process.stdout.write = (chunk) => { written += String(chunk); return true; };
    try {
      const result = await runCli(["doctor", "--data-dir", dataRoot], { dataRoot, appRoot });
      assert.equal(result.code, 0);
    } finally {
      process.stdout.write = originalWrite;
    }
  });
  assert.equal(written, "WARN Port: will use the saved address\nNo problems found.\n");
});
