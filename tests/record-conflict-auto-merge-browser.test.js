"use strict";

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

async function stateSnapshot(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return response.json();
}

test("the browser merges independent local and remote edits to one record", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Automatic merge browser");
  const recordId = "auto-merge-browser-target";
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: recordId,
    baseRevision: 0,
    value: {
      id: recordId,
      name: "Seeded target",
      organization: "Original organization",
      notes: "Original notes",
      link: "",
      taxonomy: [],
      status: "new",
      priority: "Medium",
      nextActionDate: "",
      nextActionTime: "",
      campaignId: "",
      tags: [],
      repeatInterval: 0,
      repeatUnit: "",
      deletedAt: "",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      hasRepeated: false,
    },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker app loads");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-open="${recordId}"]') !== null`)), true, "the seeded target appears in Marketing");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${recordId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens in its record window");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow [data-rw-notes]') !== null`)), true, "the Notes editor opens");
  await evaluate(page, `(() => {
    const notes = document.querySelector("#recordWindow [data-rw-notes]");
    notes.value = "Local notes edit";
    notes.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);

  const snapshot = await stateSnapshot(server.url, startup.id);
  const current = snapshot.state.items.find((item) => item.id === recordId);
  const baseRevision = snapshot.revisionMap?.records?.items?.[recordId];
  assert.ok(current, "the original target remains in the isolated database");
  assert.ok(Number.isFinite(baseRevision), "the snapshot supplies the record revision the browser is editing");
  const remote = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: recordId,
    baseRevision,
    value: { ...current, organization: "Remote organization edit" },
  }]);
  assert.equal(remote.status, 200, await remote.text());

  await evaluate(page, `document.querySelector("#recordWindow [data-rw-save]").click()`);
  assert.equal(await waitFor(async () => {
    const state = (await stateSnapshot(server.url, startup.id)).state;
    const item = state.items.find((entry) => entry.id === recordId);
    return item?.organization === "Remote organization edit" && item?.notes === "Local notes edit";
  }, 15_000, 100), true, "the retry preserves both the remote organization and local notes edits");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/api.js", "js/record-window.js", "scripts/record-conflict-merge.js"]) {
    const script = scripts.find((entry) => entry.url === scriptUrl(name));
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }

  // c8 reads the same raw V8 ScriptCoverage shape as Profiler.takePreciseCoverage.
  // Only coverage runs set NODE_V8_COVERAGE, so ordinary npm test leaves no report files.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-automatic-merge-browser.json`), JSON.stringify({ result: scripts }));
  }
});
