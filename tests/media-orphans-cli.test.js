"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createStartup } = require("../lib/startups");
const { TrackerSqliteStore } = require("../lib/tracker-sqlite-store");

const tool = path.join(__dirname, "..", "tools", "media-orphans.js");

function runTool(home, ...args) {
  return execFileSync(process.execPath, [tool, "--data-dir", home, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      STARTUP_TRACKER_HOME: home,
      STARTUP_TRACKER_TEST_RUN: "1",
      TRACKER_DB_PATH: path.join(home, "data", "tracker.sqlite"),
      TRACKER_MEDIA_DIR: path.join(home, "media"),
    },
  });
}

test("media-orphans prints text and JSON reports without deleting files", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "media-orphans-cli-"));
  try {
    const databaseFile = path.join(home, "data", "tracker.sqlite");
    const mediaDir = path.join(home, "media");
    fs.mkdirSync(path.dirname(databaseFile), { recursive: true });
    const store = new TrackerSqliteStore(databaseFile);
    let startup;
    try {
      startup = createStartup(store, { name: "Known" }, { origin: "tool" });
      store.replaceState(startup.id, { mediaItems: [{ id: "used", storedName: "used.bin" }] }, { origin: "tool" });
    } finally {
      store.close();
    }

    const startupMediaDir = path.join(mediaDir, startup.id);
    fs.mkdirSync(startupMediaDir, { recursive: true });
    fs.writeFileSync(path.join(startupMediaDir, "small.bin"), "abc");
    fs.writeFileSync(path.join(startupMediaDir, "kilobyte.bin"), Buffer.alloc(1024));
    fs.writeFileSync(path.join(startupMediaDir, "megabyte.bin"), Buffer.alloc(1024 * 1024));
    fs.writeFileSync(path.join(startupMediaDir, "used.bin"), "still referenced");
    fs.mkdirSync(path.join(mediaDir, "gone-0001"));

    const text = runTool(home);
    assert.ok(text.includes(`unused file  ${path.join(startupMediaDir, "small.bin")}  (3 B)`));
    assert.ok(text.includes(`unused file  ${path.join(startupMediaDir, "kilobyte.bin")}  (1.0 KB)`));
    assert.ok(text.includes(`unused file  ${path.join(startupMediaDir, "megabyte.bin")}  (1.0 MB)`));
    assert.ok(text.includes(`no startup   ${path.join(mediaDir, "gone-0001")}`));
    assert.match(text, /3 unused file\(s\), 1\.0 MB; 1 folder\(s\).*Nothing was deleted\./);
    assert.doesNotMatch(text, /used\.bin/);

    const report = JSON.parse(runTool(home, "--json"));
    assert.equal(report.dataFolder, home);
    assert.equal(report.mediaDir, mediaDir);
    assert.deepEqual(report.files.map(({ name, size }) => [name, size]).sort(), [
      ["kilobyte.bin", 1024],
      ["megabyte.bin", 1024 * 1024],
      ["small.bin", 3],
    ]);
    assert.deepEqual(report.folders.map(({ startupId }) => startupId), ["gone-0001"]);
    for (const name of ["small.bin", "kilobyte.bin", "megabyte.bin", "used.bin"]) {
      assert.ok(fs.existsSync(path.join(startupMediaDir, name)), `${name} remains on disk`);
    }

    fs.rmSync(path.join(startupMediaDir, "small.bin"));
    fs.rmSync(path.join(startupMediaDir, "kilobyte.bin"));
    fs.rmSync(path.join(startupMediaDir, "megabyte.bin"));
    fs.rmSync(path.join(mediaDir, "gone-0001"), { recursive: true });
    assert.match(runTool(home), /No orphan files\./);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("media-orphans reports a missing database as a command error", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "media-orphans-missing-"));
  try {
    assert.throws(() => runTool(home), (error) => {
      assert.equal(error.status, 1);
      assert.match(error.stderr.toString(), /media-orphans: No database at .*tracker\.sqlite\./);
      return true;
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
