"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const { makeTempHome, startServer } = require("./helpers/server");
const { browserFetch, createStartup, saveOperations, sendJson } = require("./helpers/api");
const { findChrome, launchChrome, openPage, evaluate, waitFor } = require("../tools/theme-previews.js");

const chromePath = findChrome();
const requireBrowser = process.env.STARTUP_TRACKER_REQUIRE_BROWSER === "1";
const PUBLIC = path.resolve(__dirname, "../public");

function localScripts(coverage, origin) {
  return coverage.flatMap((script) => {
    let url;
    try { url = new URL(script.url); } catch { return []; }
    if (url.origin !== origin || !(url.pathname === "/app.js" || url.pathname.startsWith("/js/") || url.pathname.startsWith("/scripts/"))) return [];
    const filename = path.resolve(PUBLIC, `.${decodeURIComponent(url.pathname)}`);
    const relative = path.relative(PUBLIC, filename);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !filename.endsWith(".js") || !fs.existsSync(filename)) return [];
    return [{ ...script, url: pathToFileURL(filename).href }];
  });
}

async function readState(serverUrl, startupId) {
  const response = await browserFetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return response.json();
}

test("a browser keeps an edit through startup restore until the user confirms Keep mine", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const home = makeTempHome("startup-tracker-restored-conflict-browser-");
  let server;
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server?.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  server = await startServer({ home });
  const startup = await createStartup(server.url, "Restored conflict browser");
  const targetId = "restore-conflict-target";
  const originalName = "Before the checkpoint";
  const saved = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: targetId,
    baseRevision: 0,
    value: { id: targetId, name: originalName, organization: "Example company", status: "new", tags: [] },
  }]);
  assert.equal(saved.status, 200, await saved.text());

  const backupResponse = await sendJson(`${server.url}api/backups`, "POST", { label: "restored-conflict-checkpoint" });
  assert.equal(backupResponse.status, 201);
  const { backup } = await backupResponse.json();

  const beforeRemoteEdit = await readState(server.url, startup.id);
  const recordRevision = beforeRemoteEdit.revisionMap.records.items[targetId];
  const remoteEdit = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: targetId,
    baseRevision: recordRevision,
    value: { id: targetId, name: "Server version after checkpoint", organization: "Example company", status: "new", tags: [] },
  }]);
  assert.equal(remoteEdit.status, 200, await remoteEdit.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object"`), 15_000, 100), true, "the startup page loads");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes("Server version after checkpoint")`)), true, "the page loads the post-checkpoint server version");

  await page.send("Network.enable");
  await page.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  assert.equal(await evaluate(page, "navigator.onLine"), false, "the browser is offline before editing");

  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindow [data-field-input="name"]'))`)), true, "the target details render");

  const localName = "Browser edit waiting for the user";
  await evaluate(page, `(() => {
    const input = document.querySelector('#recordWindow [data-field-input="name"]');
    input.value = ${JSON.stringify(localName)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('#recordWindow [data-rw-save]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes(${JSON.stringify(localName)})
    && document.querySelector("#saveStateLabel").textContent.includes("Saved locally")`), 10_000, 100), true, "the unsent browser edit stays visible and is cached locally");
  assert.equal((await readState(server.url, startup.id)).state.items.find((item) => item.id === targetId).name,
    "Server version after checkpoint", "offline edits do not reach the server");

  const restoreResponse = await sendJson(`${server.url}api/backups/${encodeURIComponent(backup.id)}/restore`, "POST", {
    scope: "startup",
    startupId: startup.id,
  });
  assert.equal(restoreResponse.status, 200, await restoreResponse.text());
  assert.equal((await readState(server.url, startup.id)).state.items.find((item) => item.id === targetId).name, originalName,
    "the isolated startup is restored to the checkpoint");

  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await evaluate(page, "window.dispatchEvent(new Event('focus'))");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#saveStateLabel").classList.contains("conflict")
    && Boolean(document.querySelector('#saveStateLabel [data-conflict-action="review"]'))`), 15_000, 100), true, "reconnect holds the stale edit for review after restore");
  assert.equal(await evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes(${JSON.stringify(localName)})`), true,
    "the browser keeps its local version visible while the decision is pending");

  await evaluate(page, `document.querySelector('#saveStateLabel [data-conflict-action="review"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordConflictModal").classList.contains("open")`)), true, "the conflict review opens");
  const review = await evaluate(page, `document.querySelector("#recordConflictReview").textContent`);
  assert.match(review, /Replaced by a restore or import/);
  assert.ok(review.includes(localName));
  assert.ok(review.includes(originalName));

  await evaluate(page, `document.querySelector("#keepMineConflictButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="yes"]'))`)), true, "keeping the local edit asks for confirmation");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(async () => (await readState(server.url, startup.id)).state.items.find((item) => item.id === targetId)?.name === localName,
    15_000, 100), true, "the confirmed edit is rebased and saved to the restored startup");
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#saveStateLabel").classList.contains("conflict")`)), true, "the conflict indicator clears after the save");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appScript = scripts.find((entry) => entry.url === pathToFileURL(path.join(PUBLIC, "app.js")).href);
  assert.ok(appScript, "the browser executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "the app has executed V8 ranges");
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-restored-conflict-browser.json`), JSON.stringify({ result: scripts }));
  }
});
