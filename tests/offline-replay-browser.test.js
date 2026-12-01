"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { createStartup, saveOperations } = require("./helpers/api");
const { findChrome, launchChrome, openPage, evaluate, waitFor } = require("../tools/theme-previews");

const chromePath = findChrome();
const requireBrowser = process.env.STARTUP_TRACKER_REQUIRE_BROWSER === "1";
const publicDir = path.resolve(__dirname, "../public");

test("an offline edit survives reload and syncs when the server returns", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });
  const startup = await createStartup(server.url, "Offline browser");
  const targetId = "offline-target";
  const seeded = await saveOperations(server.url, startup.id, [{ type: "upsert", section: "items", id: targetId, baseRevision: 0, value: { id: targetId, name: "Original", status: "new", tags: [] } }]);
  assert.equal(seeded.status, 200);
  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  const url = new URL(`/s/${startup.id}/`, server.url).href;
  await page.send("Page.navigate", { url });
  assert.equal(await waitFor(() => evaluate(page, `Boolean(window.StartupTrackerPage && document.querySelector('[data-app-tab="pipeline"]'))`), 15_000), true);
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes("Original")`)), true, "the server record loads before disconnecting");
  assert.equal(await waitFor(() => evaluate(page, `(async () => {
    const api = window.StartupTrackerApi;
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open(api.cacheDbName(${JSON.stringify(startup.id)})); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const saved = await new Promise((resolve, reject) => { const request = db.transaction(api.CACHE_STORE_NAME).objectStore(api.CACHE_STORE_NAME).get("current"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    db.close(); return Boolean(saved?.state?.items?.some((item) => item.id === ${JSON.stringify(targetId)}));
  })()`)), true, "a clean copy reaches IndexedDB");

  const offlineScript = await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const original = window.fetch; window.fetch = (input, options) => String(input).includes(${JSON.stringify(`/api/s/${startup.id}/state`)}) ? Promise.reject(new TypeError("offline")) : original(input, options); })();` });
  await evaluate(page, "window.__startupTrackerReloadMarker = true");
  await page.send("Page.reload");
  assert.equal(await waitFor(() => evaluate(page, `window.__startupTrackerReloadMarker !== true && Boolean(window.StartupTrackerPage && document.querySelector('[data-app-tab="pipeline"]'))`), 20_000), true, "the reloaded page replaces the old context");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes("Original")`)), true, "the record opens from the cache offline");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]').click()`);
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  await evaluate(page, `(() => { const field = document.querySelector('#recordWindow [data-field-input="name"]'); field.value = "Offline edit"; field.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector('#recordWindow [data-rw-save]').click(); })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes("Offline edit")`)), true);
  assert.equal(await waitFor(() => evaluate(page, `window.StartupTrackerApi.readOutboxStatus(${JSON.stringify(startup.id)}).then((outbox) => outbox.pending > 0)`)), true, "the edit is queued locally");
  const offlineCoverage = await page.send("Profiler.takePreciseCoverage");

  await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: offlineScript.identifier });
  await evaluate(page, "window.__startupTrackerReloadMarker = true");
  await page.send("Page.reload");
  assert.equal(await waitFor(() => evaluate(page, `window.__startupTrackerReloadMarker !== true`), 20_000), true, "the online page replaces the offline context");
  assert.equal(await waitFor(async () => {
    const data = await (await fetch(new URL(`api/s/${startup.id}/state`, server.url))).json();
    return data.state?.items?.some((item) => item.id === targetId && item.name === "Offline edit");
  }, 20_000), true, "the queued edit is replayed to the server");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const origin = new URL(server.url).origin;
  const scripts = [...offlineCoverage.result, ...result].flatMap((script) => {
    let source;
    try { source = new URL(script.url); } catch { return []; }
    if (source.origin !== origin || !(source.pathname === "/app.js" || source.pathname.startsWith("/js/") || source.pathname.startsWith("/scripts/"))) return [];
    const filename = path.resolve(publicDir, `.${decodeURIComponent(source.pathname)}`);
    const relative = path.relative(publicDir, filename);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !filename.endsWith(".js") || !fs.existsSync(filename)) return [];
    return [{ ...script, url: pathToFileURL(filename).href }];
  });
  assert.ok(scripts.some((script) => script.url === pathToFileURL(path.join(publicDir, "app.js")).href));
  if (process.env.NODE_V8_COVERAGE) fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-offline-browser.json`), JSON.stringify({ result: scripts }));
});
