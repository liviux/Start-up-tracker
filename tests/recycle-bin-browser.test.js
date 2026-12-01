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

async function savedState(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  return (await response.json()).state;
}

test("the recycle bin restores a target in Chromium and contributes V8 coverage", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Recycle browser");
  const targetId = "recycle-browser-target";
  const targetName = "Recycle bin browser target";
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: targetId,
    baseRevision: 0,
    value: { id: targetId, name: targetName, organization: "Example startup", tags: [] },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]') !== null`)), true, "the saved target appears in Marketing");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens in the record window");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-delete]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]') !== null`)), true, "moving a target to the bin asks first");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]') === null`)), true, "the target leaves the live list");

  assert.equal(await waitFor(async () => {
    const state = await savedState(server.url, startup.id);
    return state.deletedItems?.some((item) => item.id === targetId) && !state.items?.some((item) => item.id === targetId);
  }, 10_000, 100), true, "the delete reaches the server as a soft delete");

  await evaluate(page, `document.querySelector("#settingsButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsPanel").open`)), true, "Settings opens");
  await evaluate(page, `document.querySelector('[data-settings-section="recycle"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#settingsContent .settings-bin-item')?.textContent.includes(${JSON.stringify(targetName)})`)), true, "the recycle bin lists the deleted target");
  await evaluate(page, `document.querySelector('#settingsContent [aria-label="Restore ${targetName}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#settingsContent .settings-bin-item')?.textContent.includes(${JSON.stringify(targetName)})`)), true, "the target leaves the recycle bin after restore");

  assert.equal(await waitFor(async () => {
    const state = await savedState(server.url, startup.id);
    return state.items?.some((item) => item.id === targetId && item.name === targetName) && !state.deletedItems?.some((item) => item.id === targetId);
  }, 10_000, 100), true, "the restore reaches the server in the original section");
  await evaluate(page, `document.querySelector("#settingsClose").click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#settingsPanel").open`)), true, "Settings closes after restore");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]') !== null`)), true, "the restored target returns to Marketing");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/settings.js", "js/recycle.js"]) {
    const script = scripts.find((entry) => entry.url === scriptUrl(name));
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }

  // c8 reads the same raw V8 ScriptCoverage shape as Profiler.takePreciseCoverage.
  // Only coverage runs set NODE_V8_COVERAGE, so ordinary npm test leaves no report files.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-browser.json`), JSON.stringify({ result: scripts }));
  }
});
