"use strict";

// Compare and restore a target revision through the browser's History tab.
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

async function stateAt(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return (await response.json()).state;
}

test("a target's History compares revisions and restores a prior value in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "History browser demo");
  const id = "history-browser-target";
  const originalName = "Original demo target";
  const updatedName = "Updated demo target";
  const originalNotes = [
    "# Initial launch outline",
    ...Array.from({ length: 12 }, (_, index) => `Background detail ${index + 1}.`),
    "Original close: share the pilot plan.",
  ].join("\n");
  const updatedNotes = [
    "# Revised launch outline",
    ...Array.from({ length: 12 }, (_, index) => `Background detail ${index + 1}.`),
    "Updated close: share the revised pilot plan.",
  ].join("\n");
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id,
    baseRevision: 0,
    value: { id, name: originalName, organization: "Example startup", notes: originalNotes },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object"`), 15_000, 100), true, "the tracker and browser modules load");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#taskRows [data-sp-row="${id}"]'))`)), true, "the seeded target appears in Marketing");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${id}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(originalName)}`)), true, "the target opens in its record window");

  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  await evaluate(page, `(() => {
    const name = document.querySelector('#recordWindow [data-field-input="name"]');
    name.value = ${JSON.stringify(updatedName)};
    name.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-edit [data-rw-notes]'))`)), true, "the notes editor opens");
  await evaluate(page, `(() => {
    const notes = document.querySelector('#recordWindowPane-edit [data-rw-notes]');
    notes.value = ${JSON.stringify(updatedNotes)};
    notes.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('#recordWindow [data-rw-save]').click();
  })()`);
  assert.equal(await waitFor(async () => {
    const state = await stateAt(server.url, startup.id);
    const record = state.items.find((item) => item.id === id);
    return record?.name === updatedName && record.notes === updatedNotes;
  }, 10_000, 100), true, "the current name and notes persist before comparing history");
  const historyResponse = await fetch(new URL(`api/s/${startup.id}/state/history?section=items&id=${id}`, server.url));
  const historyPayload = await historyResponse.json();
  assert.equal(historyResponse.status, 200, JSON.stringify(historyPayload));
  assert.ok(historyPayload.entries.some((entry) => entry.event === "created") && historyPayload.entries.some((entry) => entry.event === "updated"), `the API records both revisions: ${JSON.stringify(historyPayload.entries)}`);

  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${id}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(updatedName)}`)), true, "the saved target reopens at its current version");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="history"]').click()`);
  const historyReady = await waitFor(() => evaluate(page, `document.querySelectorAll('#recordWindowPane-history .record-history-entry [data-history-compare]').length >= 2`), 3_000, 100);
  if (!historyReady) {
    const pane = await evaluate(page, `(() => ({ pane: document.querySelector('#recordWindowPane-history')?.innerHTML, selected: document.querySelector('#recordWindow [data-rw-tab="history"]')?.getAttribute('aria-selected') }))()`);
    assert.fail(`History did not render the expected entries: ${JSON.stringify(pane)}`);
  }
  await evaluate(page, `document.querySelectorAll('#recordWindowPane-history .record-history-entry [data-history-compare]')[0].click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindowPane-history .record-history-compare-waiting')?.textContent.includes("Pick a second entry")`)), true, "History asks for a second version");
  await evaluate(page, `document.querySelectorAll('#recordWindowPane-history .record-history-entry [data-history-compare]')[1].click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-history .record-history-compare:not(.record-history-compare-waiting)'))`)), true, "the two selected revisions are compared");
  assert.deepEqual(await evaluate(page, `(() => {
    const panel = document.querySelector('#recordWindowPane-history .record-history-compare:not(.record-history-compare-waiting)');
    const name = Array.from(panel.querySelectorAll('.record-history-field')).find((field) => field.querySelector('.record-history-field-name')?.textContent === "Name");
    return { before: name?.querySelector('.record-history-scalar-before')?.textContent, after: name?.querySelector('.record-history-scalar-after')?.textContent };
  })()`), { before: originalName, after: updatedName }, "the comparison shows the old and current name");

  await evaluate(page, `(() => {
    const panel = document.querySelector('#recordWindowPane-history .record-history-compare:not(.record-history-compare-waiting)');
    const notes = Array.from(panel.querySelectorAll('.record-history-field')).find((field) => field.querySelector('.record-history-field-name')?.textContent === "Notes");
    notes.querySelector('[data-history-wrap]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindowPane-history .record-history-diff.is-wrapped') !== null`)), true, "long note lines can be wrapped while comparing");
  await evaluate(page, `document.querySelector('#recordWindowPane-history .record-history-compare [data-history-preview]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#historyPreviewModal').hidden && document.querySelector('#historyPreviewModal').classList.contains('open')`)), true, "the note's Markdown preview opens");
  const preview = await evaluate(page, `({ before: document.querySelector('#historyPreviewModalBody .record-history-preview-before')?.textContent, after: document.querySelector('#historyPreviewModalBody .record-history-preview-after')?.textContent })`);
  assert.ok(preview.before.includes("Initial launch outline") && preview.before.includes("Original close: share the pilot plan."), "the preview shows the original note");
  assert.ok(preview.after.includes("Revised launch outline") && preview.after.includes("Updated close: share the revised pilot plan."), "the preview shows the updated note");
  await evaluate(page, `document.querySelector('#closeHistoryPreviewModal').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#historyPreviewModal').hidden`), 2_000, 50), true, "the preview closes and returns to History");

  await evaluate(page, `(() => {
    const gap = document.querySelector('#recordWindowPane-history .record-history-compare [data-history-gap-edge="all"]');
    gap.click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-history .record-history-compare [data-history-gap-edge="none"]'))`)), true, "unchanged lines can be revealed in the note diff");
  await evaluate(page, `document.querySelector('#recordWindowPane-history .record-history-compare [data-history-gap-edge="none"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-history .record-history-compare [data-history-gap-edge="all"]'))`)), true, "the unchanged lines can be folded again");

  await evaluate(page, `(() => {
    const panel = document.querySelector('#recordWindowPane-history .record-history-compare:not(.record-history-compare-waiting)');
    const notes = Array.from(panel.querySelectorAll('.record-history-field')).find((field) => field.querySelector('.record-history-field-name')?.textContent === "Notes");
    notes.querySelector('[data-history-restore]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#historyRestoreModal').hidden && document.querySelector('#historyRestoreModal').classList.contains('open')`)), true, "restoring a historical note asks for confirmation");
  assert.equal(await evaluate(page, `document.querySelector('#historyRestoreModalField').textContent`), "Notes", "the confirmation names the field being restored");
  assert.deepEqual(await evaluate(page, `({ now: document.querySelector('#historyRestoreModalBody .record-history-preview-before pre')?.textContent, restored: document.querySelector('#historyRestoreModalBody .record-history-preview-after pre')?.textContent })`), { now: updatedNotes, restored: originalNotes }, "the confirmation previews the current and restored values");
  await evaluate(page, `document.querySelector('#confirmHistoryRestoreModal').click()`);
  assert.equal(await waitFor(async () => {
    const state = await stateAt(server.url, startup.id);
    const record = state.items.find((item) => item.id === id);
    return record?.name === updatedName && record.notes === originalNotes;
  }, 10_000, 100), true, "confirming restore persists the prior note without changing the name");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindowPane-edit [data-rw-notes]')?.value === ${JSON.stringify(originalNotes)}`)), true, "the open editor shows the restored note");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/record-window.js", "scripts/record-history-timeline.js", "scripts/record-history-diff.js"]) {
    const script = scripts.find((entry) => entry.url === scriptUrl(name));
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-browser.json`), JSON.stringify({ result: scripts }));
  }
});
