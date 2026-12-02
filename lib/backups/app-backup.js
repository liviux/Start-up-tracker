"use strict";

// A general app backup: one zip with a verified snapshot of the whole
// database and every uploaded media file.
//
//   manifest.json
//   tracker.sqlite
//   media/<path>            the same layout as the data folder's media folder
//
// The database is copied with VACUUM INTO by the store, so the file verifies
// before it is added. Nothing here touches a startup's records directly: an
// import replaces the whole database through the store, then writes the media
// files the archive lists. Files the archive does not list are left alone.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { GLOBAL_STARTUP_ID, STARTUPS_SECTION } = require("../tracker-sqlite-store");
const { createZip, readZip, listZip, readEntryData, ZipError, DEFAULT_LIMITS } = require("./zip");

const FORMAT = "startup-tracker-app-backup";
const FORMAT_VERSION = 1;
const MANIFEST_FILE = "manifest.json";
const DATABASE_FILE = "tracker.sqlite";
const MEDIA_PREFIX = "media/";
const SECRETS_FILE = "secrets/agent-env.json";

class AppBackupError extends Error {
  constructor(message, code = "badAppBackup", statusCode = 400) {
    super(message);
    this.name = "AppBackupError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function walkMedia(mediaDir) {
  const files = [];
  if (!mediaDir || !fs.existsSync(mediaDir)) return files;
  const visit = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(folder, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(full, relative);
      else if (entry.isFile()) files.push({ relative, full });
    }
  };
  visit(mediaDir, "");
  return files.sort((a, b) => a.relative.localeCompare(b.relative));
}

function parseJson(buffer, label) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch (error) {
    throw new AppBackupError(`${label} is not valid JSON: ${error.message}`, "badJson");
  }
}

function checkFormat(manifest) {
  if (!manifest || manifest.format !== FORMAT) throw new AppBackupError("This file is not a general backup.", "notAppBackup");
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new AppBackupError(`This backup uses format version ${manifest.formatVersion}; this version reads ${FORMAT_VERSION}.`, "formatVersion");
  }
}

// Whether the archive's manifest says it is a general backup. Only the small
// manifest is read, so a startup export is never decompressed twice.
function peekAppBackup(buffer) {
  try {
    const entry = listZip(buffer).find((item) => item.name === MANIFEST_FILE);
    if (!entry) return null;
    const manifest = JSON.parse(readEntryData(buffer, entry).toString("utf8"));
    return manifest?.format === FORMAT ? manifest : null;
  } catch {
    return null;
  }
}

function readAppBackup(buffer, limits = DEFAULT_LIMITS) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new AppBackupError("The file is empty.", "empty");
  let files;
  try {
    files = readZip(buffer, limits);
  } catch (error) {
    if (error instanceof ZipError) throw new AppBackupError(error.message, error.code);
    throw error;
  }
  const byName = new Map(files.map((file) => [file.name, file.data]));
  const manifestData = byName.get(MANIFEST_FILE);
  if (!manifestData) throw new AppBackupError("The archive has no manifest.json.", "notAppBackup");
  const manifest = parseJson(manifestData, MANIFEST_FILE);
  checkFormat(manifest);
  const database = byName.get(DATABASE_FILE);
  if (!database || database.length === 0) throw new AppBackupError(`The archive has no ${DATABASE_FILE}.`, "incomplete");

  const secrets = byName.get(SECRETS_FILE) || null;
  if (secrets) {
    const parsedSecrets = parseJson(secrets, SECRETS_FILE);
    if (!parsedSecrets || typeof parsedSecrets !== "object" || Array.isArray(parsedSecrets)) {
      throw new AppBackupError(`${SECRETS_FILE} does not hold an object.`, "badSecrets");
    }
  }

  const media = [];
  for (const [name, data] of byName) {
    if (name === MANIFEST_FILE || name === DATABASE_FILE || name === SECRETS_FILE) continue;
    if (!name.startsWith(MEDIA_PREFIX)) throw new AppBackupError(`The archive holds an unexpected file: ${name}`, "unexpectedEntry");
    const relative = name.slice(MEDIA_PREFIX.length);
    if (!relative) throw new AppBackupError("The archive holds an empty media path.", "badMediaPath");
    const segments = relative.split("/");
    if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
      throw new AppBackupError(`The archive holds an unsafe media path: ${relative}`, "badMediaPath");
    }
    media.push({ path: relative, data });
  }

  return {
    manifest,
    database,
    media,
    secrets,
    mediaBytes: media.reduce((sum, file) => sum + file.data.length, 0),
  };
}

function exportAppBackup({ store, mediaDir, secretsDir, appVersion = "", workDir, now = new Date() } = {}) {
  if (!store || typeof store.createSnapshot !== "function") throw new TypeError("A store is required.");
  if (!workDir) throw new TypeError("A work folder is required.");
  fs.mkdirSync(workDir, { recursive: true });
  const snapshotFile = path.join(workDir, `app-backup-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
  try {
    const snapshot = store.createSnapshot(snapshotFile);
    const database = fs.readFileSync(snapshotFile);
    const media = walkMedia(mediaDir);
    const mediaBytes = media.reduce((sum, file) => sum + fs.statSync(file.full).size, 0);
    const secretsFile = secretsDir ? path.join(secretsDir, "agent-env.json") : "";
    const secrets = secretsFile && fs.existsSync(secretsFile) && fs.lstatSync(secretsFile).isFile() ? fs.readFileSync(secretsFile) : null;
    if (secrets) {
      const parsedSecrets = parseJson(secrets, secretsFile);
      if (!parsedSecrets || typeof parsedSecrets !== "object" || Array.isArray(parsedSecrets)) {
        throw new AppBackupError(`${secretsFile} does not hold an object.`, "badSecrets");
      }
    }
    const startups = (store.readSection(GLOBAL_STARTUP_ID, STARTUPS_SECTION) || []).map((startup) => ({ id: startup.id, name: startup.name }));
    const manifest = {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      exportedAt: now.toISOString(),
      app: { name: "Startup Tracker", version: appVersion },
      database: { file: DATABASE_FILE, revision: snapshot.revision, stateHash: snapshot.stateHash, bytes: snapshot.bytes },
      startups,
      media: { files: media.length, bytes: mediaBytes },
      secrets: Boolean(secrets),
    };
    const entries = [
      { name: MANIFEST_FILE, data: `${JSON.stringify(manifest, null, 2)}\n` },
      { name: DATABASE_FILE, data: database },
    ];
    if (secrets) entries.push({ name: SECRETS_FILE, data: secrets });
    for (const file of media) entries.push({ name: `${MEDIA_PREFIX}${file.relative}`, data: fs.readFileSync(file.full) });
    return {
      contentType: "application/zip",
      extension: "zip",
      data: createZip(entries, { now }),
      manifest,
    };
  } finally {
    fs.rmSync(snapshotFile, { force: true });
  }
}

function mediaSegments(relative) {
  const text = String(relative || "");
  if (!text || text.includes("\0") || text.includes("\\") || text.startsWith("/") || /^[A-Za-z]:/.test(text)) {
    throw new AppBackupError(`Unsafe media path: ${relative}`, "badMediaPath");
  }
  const segments = text.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new AppBackupError(`Unsafe media path: ${relative}`, "badMediaPath");
  }
  return segments;
}

function checkMediaPath(relative) {
  const segments = mediaSegments(relative);
  // Dot-leading names are skipped by every media walk, so an archive that
  // holds one would create a file no later backup would include.
  if (String(relative).length > 1024 || segments.some((segment) => segment.startsWith("."))) {
    throw new AppBackupError(`Unsafe media path: ${relative}`, "badMediaPath");
  }
  return segments;
}

// Walks the parent folders one by one so a symbolic link cannot lead a write
// outside the media folder. Missing folders are created with the tracker's
// private permissions.
function mediaTarget(realRoot, relative) {
  const segments = mediaSegments(relative);
  let folder = realRoot;
  for (const segment of segments.slice(0, -1)) {
    const next = path.join(folder, segment);
    let stats;
    try {
      stats = fs.lstatSync(next);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      fs.mkdirSync(next, { mode: 0o700 });
      folder = next;
      continue;
    }
    if (stats.isSymbolicLink()) throw new AppBackupError(`Refusing to write through a symbolic link: ${relative}`, "symlink", 403);
    if (!stats.isDirectory()) throw new AppBackupError(`A media folder is in the way: ${relative}`, "badMediaTarget", 409);
    folder = next;
  }
  const realParent = fs.realpathSync(folder);
  if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
    throw new AppBackupError(`Unsafe media path: ${relative}`, "badMediaPath");
  }
  return path.join(realParent, segments.at(-1));
}

function writeAtomicFile(target, data, mode = 0o666) {
  const temporary = path.join(path.dirname(target), `.importing-${process.pid}-${crypto.randomBytes(8).toString("hex")}`);
  let created = false;
  try {
    const descriptor = fs.openSync(temporary, "wx", mode);
    created = true;
    try {
      fs.writeFileSync(descriptor, data);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporary, target);
    created = false;
  } finally {
    if (created) fs.rmSync(temporary, { force: true });
  }
}

// Writes the archive's media files over the media folder, one file at a time.
// A file that already has the same content is left alone; files the archive
// does not list are never deleted.
function writeMediaTree(mediaDir, files) {
  let written = 0;
  let bytes = 0;
  fs.mkdirSync(mediaDir, { recursive: true, mode: 0o700 });
  const realRoot = fs.realpathSync(mediaDir);
  for (const file of files || []) {
    checkMediaPath(file.path);
    const target = mediaTarget(realRoot, file.path);
    let existing = null;
    try {
      existing = fs.lstatSync(target);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (existing) {
      if (existing.isSymbolicLink()) throw new AppBackupError(`Refusing to write through a symbolic link: ${file.path}`, "symlink", 403);
      if (!existing.isFile()) throw new AppBackupError(`A media folder is in the way: ${file.path}`, "badMediaTarget", 409);
      if (existing.size === file.data.length && fs.readFileSync(target).equals(file.data)) continue;
    }
    writeAtomicFile(target, file.data);
    written += 1;
    bytes += file.data.length;
  }
  return { written, bytes };
}

// Writes the archive's agent environment values beside the local API token.
// The API token is never part of a general backup.
function writeSecrets(secretsDir, data) {
  if (!data || !secretsDir) return { written: false };
  const target = path.join(secretsDir, "agent-env.json");
  if (fs.existsSync(target) && fs.lstatSync(target).isFile() && fs.readFileSync(target).equals(data)) return { written: false };
  fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  writeAtomicFile(target, data, 0o600);
  return { written: true };
}

module.exports = {
  FORMAT,
  FORMAT_VERSION,
  MANIFEST_FILE,
  DATABASE_FILE,
  MEDIA_PREFIX,
  SECRETS_FILE,
  AppBackupError,
  exportAppBackup,
  peekAppBackup,
  readAppBackup,
  mediaTarget,
  writeMediaTree,
  writeAtomicFile,
  writeSecrets,
};
