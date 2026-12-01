"use strict";

// Exercise screenshot setup failures without launching Chrome or writing app assets.
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const { evaluate, openPage, waitFor } = require("../tools/theme-previews.js");
const cli = path.resolve(__dirname, "../tools/theme-previews.js");

async function withTargetList(targets, run) {
  const server = http.createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(targets));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await run(server.address().port);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("CLI rejects invalid theme and mode before creating the output directory", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "theme-previews-errors-"));
  try {
    const out = path.join(temp, "previews");
    const unknown = spawnSync(process.execPath, [cli, "--only", "unknown-theme", "--out", out], { encoding: "utf8" });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /theme-previews: Unknown theme\(s\): unknown-theme/);
    assert.equal(fs.existsSync(out), false);

    const badMode = spawnSync(process.execPath, [cli, "--only", "studio", "--mode", "sepia", "--out", out], { encoding: "utf8" });
    assert.equal(badMode.status, 1);
    assert.match(badMode.stderr, /theme-previews: --mode takes light or dark/);
    assert.equal(fs.existsSync(out), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("screenshot setup failure cleans up its server, browser profile, and output", { skip: process.platform === "win32" && "the fixture is a POSIX executable" }, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "theme-previews-flow-"));
  const fakeChrome = path.join(temp, "fake-chrome");
  const chromeSource = [
    `#!${process.execPath}`,
    '"use strict";',
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    'const http = require("node:http");',
    'const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);',
    'if (!profile) process.exit(2);',
    'const server = http.createServer((_request, response) => response.end("[]"));',
    'server.listen(0, "127.0.0.1", () => fs.writeFileSync(path.join(profile, "DevToolsActivePort"), String(server.address().port) + "\\n/devtools/browser/fake\\n"));',
    "",
  ].join("\n");
  fs.writeFileSync(fakeChrome, chromeSource);
  fs.chmodSync(fakeChrome, 0o755);
  const out = path.join(temp, "previews");
  const dataDir = path.join(temp, "tracker-data");
  try {
    const run = spawnSync(process.execPath, [cli, "--only", "studio", "--out", out, "--data-dir", dataDir], {
      encoding: "utf8",
      env: { ...process.env, STARTUP_TRACKER_CHROME: fakeChrome, TMPDIR: temp },
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /theme-previews: Chrome has no page target/);
    assert.deepEqual(fs.readdirSync(out), []);
    assert.ok(fs.existsSync(dataDir), "demo data stays inside the fixture directory");
    assert.deepEqual(fs.readdirSync(temp).filter((entry) => entry.startsWith("startup-tracker-chrome-")), []);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("page setup reports missing Chrome page targets", async () => {
  await withTargetList([], async (port) => {
    await assert.rejects(openPage(port), /Chrome has no page target/);
  });
});

test("page setup passes DevTools command errors to the caller", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  class FailingWebSocket extends EventEmitter {
    constructor() {
      super();
      queueMicrotask(() => this.emit("open"));
    }
    send(payload) {
      const { id } = JSON.parse(payload);
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, error: { message: "Page domain unavailable" } }) }));
    }
    close() { this.emit("close"); }
  }
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: FailingWebSocket });
  try {
    await withTargetList([{ type: "page", webSocketDebuggerUrl: "ws://127.0.0.1/devtools/page/1" }], async (port) => {
      await assert.rejects(openPage(port), /Page domain unavailable/);
    });
  } finally {
    if (previous) Object.defineProperty(globalThis, "WebSocket", previous);
    else delete globalThis.WebSocket;
  }
});

test("evaluation returns values and surfaces browser exceptions", async () => {
  assert.equal(await evaluate({ send: async () => ({ result: { value: "ready" } }) }, "document.readyState"), "ready");
  assert.equal(await evaluate({ send: async () => { throw new Error("Inspected target navigated or closed"); } }, "document.title"), undefined, "a navigation race is not ready yet");
  await assert.rejects(
    evaluate({ send: async () => ({ exceptionDetails: { text: "Uncaught TypeError: broken page" } }) }, "render()"),
    /Uncaught TypeError: broken page/,
  );
  await assert.rejects(
    evaluate({ send: async () => ({ exceptionDetails: {} }) }, "render()"),
    /The page threw while rendering/,
  );
  await assert.rejects(evaluate({ send: async () => { throw new Error("Runtime is gone"); } }, "1"), /Runtime is gone/);
});

test("render wait distinguishes ready from timed out states", async () => {
  assert.equal(await waitFor(async () => true, 10), true);
  assert.equal(await waitFor(async () => false, 0), false);
});
