"use strict";

// Optional integration with a launcher supplied by the operator. Only the
// launcher can provide isolation. Never take its path from restored data.
const fs = require("fs");
const path = require("path");

function configuration(env) {
  const launcher = env.STARTUP_TRACKER_AGENT_LAUNCHER;
  const root = env.STARTUP_TRACKER_AGENT_WORK_DIR;
  const origin = env.STARTUP_TRACKER_AGENT_TOOLS_URL;
  if (!launcher && !root && !origin) return null;
  if (!path.isAbsolute(launcher || "") || !path.isAbsolute(root || "") || !origin) {
    throw new Error("Agent isolation requires an absolute launcher, an absolute work directory and a tools URL.");
  }
  const url = new URL(origin);
  if (url.protocol !== "http:" || !url.port || url.port === "0" || url.origin !== origin) {
    throw new Error("The agent tools URL must be an HTTP origin with an explicit port and no path.");
  }
  fs.accessSync(launcher, fs.constants.X_OK);
  fs.accessSync(root, fs.constants.W_OK | fs.constants.X_OK);
  return { launcher, root, url };
}

const sandbox = configuration(process.env);

function workspace(prefix) {
  const dir = fs.mkdtempSync(path.join(sandbox.root, prefix));
  // A setgid parent can give a separate runner group access to just this folder.
  // The folder keeps that bit, so the files the tracker writes in it (AGENTS.md)
  // belong to the group too: a plain chmod would clear it.
  fs.chmodSync(dir, (fs.statSync(dir).mode & 0o2000) | 0o770);
  return dir;
}

function discard(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    console.error(`Could not remove agent workspace: ${error.message}`);
  }
}

module.exports = { sandbox, configuration, workspace, discard };
