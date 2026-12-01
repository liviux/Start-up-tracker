"use strict";

// Drive an overlapping concurrent edit through the real conflict review UI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { createStartup, saveOperations } = require("./helpers/api");
const { findChrome, launchChrome, openPage, evaluate, waitFor } = require("../tools/theme-previews.js");

const chromePath = findChrome();
const requireBrowser = process.env.STARTUP_TRACKER_REQUIRE_BROWSER === "1";
const PUBLIC = path.resolve(__dirname, "../public");
const RECORD_ID = "conflict-target";
const LOCAL_NAME = "Local edit in browser";
const SERVER_NAME = "Server edit from second writer";
const KEEP_MINE_NAME = "Kept local version";
const SECOND_SERVER_NAME = "Second server edit from second writer";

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

async function readStartupState(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return (await response.json()).state;
}

test("a conflicting record edit can be reviewed and resolved with the server version in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Record conflict browser test");
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: RECORD_ID,
    baseRevision: 0,
    value: { id: RECORD_ID, name: "Original target", organization: "Example company", status: "planned" },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());
  const recordUrl = new URL(`api/s/${startup.id}/state/records/items/${RECORD_ID}`, server.url);
  const recordResponse = await fetch(recordUrl);
  assert.equal(recordResponse.status, 200);
  const original = await recordResponse.json();

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelector("#saveStateLabel")?.classList.contains("synced")`), 15_000, 100), true, "the startup loads its seeded target");

  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#taskRows [data-sp-open="${RECORD_ID}"]'))`)), true, "the seeded target appears in Marketing");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${RECORD_ID}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens in its record window");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow [data-field-input="name"]')?.value === "Original target"`)), true, "the original name is loaded in Details");

  await evaluate(page, `(() => {
    const name = document.querySelector('#recordWindow [data-field-input="name"]');
    name.value = ${JSON.stringify(LOCAL_NAME)};
    name.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const externalWrite = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: RECORD_ID,
    baseRevision: original.recordRevision,
    value: { ...original.record, name: SERVER_NAME },
  }]);
  assert.equal(externalWrite.status, 200, await externalWrite.text());

  await evaluate(page, `document.querySelector('#recordWindow [data-rw-save]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#saveStateLabel").classList.contains("conflict") && document.querySelector('#saveStateLabel [data-conflict-action="review"]')`), 20_000, 100), true, "the stale save produces a reviewable record conflict");
  await evaluate(page, `document.querySelector('#saveStateLabel [data-conflict-action="review"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#recordConflictModal").hidden && document.querySelector("#recordConflictReview").textContent.includes(${JSON.stringify(LOCAL_NAME)}) && document.querySelector("#recordConflictReview").textContent.includes(${JSON.stringify(SERVER_NAME)})`)), true, "the review shows both the browser and server values");

  await evaluate(page, `document.querySelector("#useTheirsConflictButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="yes"]'))`)), true, "resolving the conflict asks for confirmation");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordConflictModal").hidden && !document.querySelector("#saveStateLabel").classList.contains("conflict")`), 30_000, 100), true, "using the server version closes the review and clears the conflict");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${RECORD_ID}"]')?.textContent.includes(${JSON.stringify(SERVER_NAME)})`), 30_000, 100), true, "the server version replaces the local edit in the list");
  assert.equal(await waitFor(async () => (await readStartupState(server.url, startup.id)).items.some((item) => item.id === RECORD_ID && item.name === SERVER_NAME), 20_000, 100), true, "the chosen server version remains stored");

  const currentResponse = await fetch(recordUrl);
  assert.equal(currentResponse.status, 200);
  const current = await currentResponse.json();
  assert.equal(current.record.name, SERVER_NAME);
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${RECORD_ID}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow').classList.contains("open")`)), true, "the resolved target opens again");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow [data-field-input="name"]')?.value === ${JSON.stringify(SERVER_NAME)}`)), true, "the resolved server record can be edited again");
  await evaluate(page, `(() => {
    const name = document.querySelector('#recordWindow [data-field-input="name"]');
    name.value = ${JSON.stringify(KEEP_MINE_NAME)};
    name.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const secondExternalWrite = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: RECORD_ID,
    baseRevision: current.recordRevision,
    value: { ...current.record, name: SECOND_SERVER_NAME },
  }]);
  assert.equal(secondExternalWrite.status, 200, await secondExternalWrite.text());

  await evaluate(page, `document.querySelector('#recordWindow [data-rw-save]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#saveStateLabel").classList.contains("conflict") && document.querySelector('#saveStateLabel [data-conflict-action="review"]')`), 20_000, 100), true, "the second stale save also produces a record conflict");
  await evaluate(page, `document.querySelector('#saveStateLabel [data-conflict-action="review"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#recordConflictModal").hidden && document.querySelector("#recordConflictReview").textContent.includes(${JSON.stringify(KEEP_MINE_NAME)}) && document.querySelector("#recordConflictReview").textContent.includes(${JSON.stringify(SECOND_SERVER_NAME)})`)), true, "the second review shows both versions");

  await evaluate(page, `document.querySelector("#keepMineConflictButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="yes"]'))`)), true, "keeping the local version asks for confirmation");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordConflictModal").hidden && !document.querySelector("#saveStateLabel").classList.contains("conflict")`), 30_000, 100), true, "keeping the local version closes the review and clears the conflict");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${RECORD_ID}"]')?.textContent.includes(${JSON.stringify(KEEP_MINE_NAME)})`), 30_000, 100), true, "the local version replaces the server edit in the list");
  assert.equal(await waitFor(async () => (await readStartupState(server.url, startup.id)).items.some((item) => item.id === RECORD_ID && item.name === KEEP_MINE_NAME), 20_000, 100), true, "the chosen local version is stored");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const app = scripts.find((script) => script.url === pathToFileURL(path.join(PUBLIC, "app.js")).href);
  assert.ok(app, "the browser executed public/app.js");
  for (const functionName of ["handleRecordConflict", "resolveRecordConflictsUsingTheirs", "resolveRecordConflictsKeepingMine"]) {
    assert.ok(app.functions.some((fn) => fn.functionName === functionName && fn.ranges.some((range) => range.count > 0)), `${functionName} executed in Chromium`);
  }
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-record-conflict-browser.json`), JSON.stringify({ result: scripts }));
  }
});
