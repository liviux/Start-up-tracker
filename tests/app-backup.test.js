"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { TrackerSqliteStore, verifyDatabaseFile } = require("../lib/tracker-sqlite-store");
const startups = require("../lib/startups");
const { createZip } = require("../lib/backups/zip");
const appBackup = require("../lib/backups/app-backup");

function tempFolder(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-app-backup-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function manifestZip(manifest, extra = []) {
  return createZip([
    { name: "manifest.json", data: `${JSON.stringify(manifest)}\n` },
    ...extra,
  ]);
}

test("a general backup round-trips the database and media, and leaves unlisted files alone", (t) => {
  const folder = tempFolder(t);
  const databasePath = path.join(folder, "tracker.sqlite");
  const mediaDir = path.join(folder, "media");
  const secretsDir = path.join(folder, "secrets");
  const workDir = path.join(folder, "work");
  const store = new TrackerSqliteStore(databasePath);
  try {
    const startup = startups.createStartup(store, { name: "Example" });
    store.replaceState(startup.id, { items: [{ id: "x", title: "In the backup" }] });
    fs.mkdirSync(path.join(mediaDir, startup.id), { recursive: true });
    fs.writeFileSync(path.join(mediaDir, startup.id, "deck.txt"), "the deck");
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(path.join(secretsDir, "agent-env.json"), '{"alpha":{"KEY":"value"}}\n');

    const exported = appBackup.exportAppBackup({
      store,
      mediaDir,
      secretsDir,
      appVersion: "9.9.9",
      workDir,
      now: new Date("2026-12-01T10:00:00.000Z"),
    });
    assert.equal(exported.contentType, "application/zip");
    assert.equal(exported.extension, "zip");
    assert.equal(exported.manifest.format, appBackup.FORMAT);
    assert.equal(exported.manifest.formatVersion, appBackup.FORMAT_VERSION);
    assert.equal(exported.manifest.exportedAt, "2026-12-01T10:00:00.000Z");
    assert.equal(exported.manifest.app.version, "9.9.9");
    assert.deepEqual(exported.manifest.startups, [{ id: startup.id, name: "Example" }]);
    assert.deepEqual(exported.manifest.media, { files: 1, bytes: 8 });
    assert.equal(exported.manifest.secrets, true);
    assert.ok(exported.data.subarray(0, 4).equals(Buffer.from("PK\x03\x04", "binary")));
    assert.equal(appBackup.peekAppBackup(exported.data)?.format, appBackup.FORMAT);

    const parsed = appBackup.readAppBackup(exported.data);
    assert.equal(parsed.database.length > 0, true);
    assert.deepEqual(parsed.media.map((file) => file.path), [`${startup.id}/deck.txt`]);
    assert.equal(parsed.media[0].data.toString("utf8"), "the deck");
    assert.equal(parsed.mediaBytes, 8);
    assert.equal(parsed.secrets.toString("utf8"), '{"alpha":{"KEY":"value"}}\n');

    const restoredDatabase = path.join(folder, "restored.sqlite");
    fs.writeFileSync(restoredDatabase, parsed.database);
    assert.equal(verifyDatabaseFile(restoredDatabase).ok, true);

    const restoredMedia = path.join(folder, "restored-media");
    fs.mkdirSync(path.join(restoredMedia, startup.id), { recursive: true });
    fs.writeFileSync(path.join(restoredMedia, startup.id, "keep.txt"), "not in the archive");
    assert.deepEqual(appBackup.writeMediaTree(restoredMedia, parsed.media), { written: 1, bytes: 8 });
    assert.equal(fs.readFileSync(path.join(restoredMedia, startup.id, "deck.txt"), "utf8"), "the deck");
    assert.equal(fs.readFileSync(path.join(restoredMedia, startup.id, "keep.txt"), "utf8"), "not in the archive");
    assert.deepEqual(appBackup.writeMediaTree(restoredMedia, parsed.media), { written: 0, bytes: 0 }, "the same file is not written again");
    assert.deepEqual(fs.readdirSync(path.join(restoredMedia, startup.id)).sort(), ["deck.txt", "keep.txt"]);

    const restoredSecrets = path.join(folder, "restored-secrets");
    assert.deepEqual(appBackup.writeSecrets(restoredSecrets, parsed.secrets), { written: true });
    assert.equal(fs.readFileSync(path.join(restoredSecrets, "agent-env.json"), "utf8"), '{"alpha":{"KEY":"value"}}\n');
    assert.deepEqual(fs.readdirSync(restoredSecrets), ["agent-env.json"]);
    assert.deepEqual(appBackup.writeSecrets(restoredSecrets, parsed.secrets), { written: false });
    assert.deepEqual(appBackup.writeSecrets(restoredSecrets, null), { written: false });
  } finally {
    store.close();
  }
});

test("a general backup refuses files that are not one, and unsafe media paths", (t) => {
  const folder = tempFolder(t);
  const mediaDir = path.join(folder, "media");
  assert.throws(() => appBackup.readAppBackup(Buffer.alloc(0)), { code: "empty" });
  assert.equal(appBackup.peekAppBackup(Buffer.from("not a zip")), null);
  assert.equal(appBackup.peekAppBackup(manifestZip({ format: "startup-tracker-export", formatVersion: 1 })), null);
  assert.throws(() => appBackup.readAppBackup(manifestZip({ format: "startup-tracker-export", formatVersion: 1 })), { code: "notAppBackup" });
  assert.throws(() => appBackup.readAppBackup(manifestZip({ format: appBackup.FORMAT, formatVersion: 2 })), { code: "formatVersion" });
  assert.throws(() => appBackup.readAppBackup(manifestZip({ format: appBackup.FORMAT, formatVersion: 1 })), { code: "incomplete" });
  assert.throws(() => appBackup.readAppBackup(manifestZip({ format: appBackup.FORMAT, formatVersion: 1 }, [
    { name: "tracker.sqlite", data: "database" },
    { name: "startups/x/startup.json", data: "{}" },
  ])), { code: "unexpectedEntry" });
  assert.throws(() => appBackup.readAppBackup(manifestZip({ format: appBackup.FORMAT, formatVersion: 1 }, [
    { name: "tracker.sqlite", data: "database" },
    { name: appBackup.SECRETS_FILE, data: "[]" },
  ])), { code: "badSecrets" });
  assert.throws(() => appBackup.readAppBackup(manifestZip({ format: appBackup.FORMAT, formatVersion: 1 }, [
    { name: "tracker.sqlite", data: "database" },
    { name: appBackup.SECRETS_FILE, data: "not json" },
  ])), { code: "badJson" });

  for (const badPath of ["../escaped.txt", "/etc/escaped.txt", "startup/../escaped.txt", "startup\\escaped.txt", ".hidden/file.txt"]) {
    assert.throws(() => appBackup.writeMediaTree(mediaDir, [{ path: badPath, data: Buffer.from("x") }]), { code: "badMediaPath" }, badPath);
  }
  assert.equal(fs.existsSync(path.join(folder, "escaped.txt")), false);

  fs.mkdirSync(path.join(mediaDir, "startup"), { recursive: true });
  fs.mkdirSync(path.join(mediaDir, "startup", "folder"));
  assert.throws(() => appBackup.writeMediaTree(mediaDir, [{ path: "startup/folder", data: Buffer.from("x") }]), { code: "badMediaTarget" });
  if (process.platform !== "win32") {
    const outside = path.join(folder, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(mediaDir, "linked"), "dir");
    assert.throws(() => appBackup.writeMediaTree(mediaDir, [{ path: "linked/escaped.txt", data: Buffer.from("x") }]), { code: "symlink" });
    assert.equal(fs.existsSync(path.join(outside, "escaped.txt")), false);
    fs.writeFileSync(path.join(outside, "target.txt"), "outside");
    fs.symlinkSync(path.join(outside, "target.txt"), path.join(mediaDir, "startup", "link.txt"));
    assert.throws(() => appBackup.writeMediaTree(mediaDir, [{ path: "startup/link.txt", data: Buffer.from("x") }]), { code: "symlink" });
  }
  assert.throws(() => appBackup.exportAppBackup({ mediaDir }), TypeError);
});
