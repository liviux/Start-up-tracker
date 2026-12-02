"use strict";

// A larger history keeps collapsed rows cheap and expands field diffs on demand.
const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { TrackerSqliteStore } = require("../lib/tracker-sqlite-store");
const { startServer } = require("./helpers/server");
const { createStartup, saveOperations } = require("./helpers/api");
const { findChrome, launchChrome, openPage, evaluate, waitFor } = require("../tools/theme-previews.js");

const chromePath = findChrome();
const requireBrowser = process.env.STARTUP_TRACKER_REQUIRE_BROWSER === "1";
const REVISION_COUNT = 100;

function note(revision) {
  return `${Array.from({ length: 120 }, (_, index) => `Stable line ${index + 1}`).join("\n")}\nRevision ${revision}`;
}

test("a large history renders collapsed digests once and expands with mouse or keyboard", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "History performance demo");
  const id = "history-performance-target";
  const entries = [];
  for (let revision = 1; revision <= REVISION_COUNT; revision += 1) {
    entries.push({
      section: "items",
      id,
      event: "updated",
      revision,
      changedAt: new Date(Date.UTC(2025, 0, revision, 12)).toISOString(),
      origin: "import",
      actor: "history fixture",
      fields: [{ path: "notes", before: note(revision - 1), after: note(revision) }],
    });
  }
  const store = new TrackerSqliteStore(path.join(server.home, "data", "tracker.sqlite"));
  try {
    store.importRecordHistory(startup.id, entries);
  } finally {
    store.close();
  }
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id,
    baseRevision: 0,
    value: { id, name: "History performance target", notes: note(REVISION_COUNT), timeline: [] },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  const historyStore = new TrackerSqliteStore(path.join(server.home, "data", "tracker.sqlite"), { readOnly: true });
  let expectedDigestDiffs;
  try {
    expectedDigestDiffs = historyStore.readRecordHistory(startup.id, "items", id, { limit: 500 }).entries
      .filter((entry) => entry.fields.some((field) => field.path === "notes")).length;
  } finally {
    historyStore.close();
  }

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object"`), 15_000, 100), true, "the tracker loads");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#taskRows [data-sp-open="${id}"]'))`)), true, "the target appears");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${id}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindowTitle').textContent === "History performance target"`)), true, "the target opens");
  await evaluate(page, `(() => {
    window.__historyProfile = { timeline: 0, diff: 0 };
    for (const [object, method, counter] of [[window.RecordHistoryTimeline, "buildTimeline", "timeline"], [window.RecordHistoryDiff, "diffLines", "diff"]]) {
      const original = object[method];
      object[method] = function (...args) {
        window.__historyProfile[counter] += 1;
        return original.apply(this, args);
      };
    }
  })()`);
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="history"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#recordWindowPane-history details.record-history-entry').length === ${REVISION_COUNT + 1}`), 15_000, 100), true, "the complete history renders");

  const initial = await evaluate(page, `({
    rows: document.querySelectorAll('#recordWindowPane-history details.record-history-entry').length,
    renderedBodies: document.querySelectorAll('#recordWindowPane-history .record-history-entry-body[data-rendered="true"]').length,
    timeline: window.__historyProfile.timeline,
    diff: window.__historyProfile.diff,
    htmlBytes: document.querySelector('#recordWindowPane-history').innerHTML.length,
  })`);
  assert.equal(initial.rows, REVISION_COUNT + 1);
  assert.equal(initial.renderedBodies, 0, "collapsed rows do not build field diffs");
  assert.equal(initial.diff, expectedDigestDiffs, "each collapsed prose digest is diffed once");

  await evaluate(page, `document.querySelector('#recordWindowPane-history [data-history-compare]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-history .record-history-compare-waiting'))`)), true, "the comparison prompt renders");
  const afterRerender = await evaluate(page, `({ ...window.__historyProfile })`);
  assert.deepEqual(afterRerender, { timeline: initial.timeline, diff: initial.diff }, "a pane rerender reuses the reconstructed timeline and digest diffs");

  await evaluate(page, `document.querySelector('#recordWindowPane-history details.record-history-entry-updated summary').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-history details.record-history-entry-updated[open] .record-history-entry-body[data-rendered="true"] .record-history-field'))`), 2_000, 50), true, "mouse expansion renders the selected row's fields");
  const afterMouse = await evaluate(page, `window.__historyProfile.diff`);
  assert.equal(afterMouse, initial.diff + 1, "expanding one row computes only its diff");

  await evaluate(page, `document.querySelectorAll('#recordWindowPane-history details.record-history-entry-updated summary')[1].focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "char", key: "Enter", code: "Enter", text: "\r", unmodifiedText: "\r" });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#recordWindowPane-history details.record-history-entry-updated[open] .record-history-entry-body[data-rendered="true"] .record-history-field').length >= 2`), 2_000, 50), true, "keyboard expansion also renders the selected row's fields");
  assert.equal(await evaluate(page, `window.__historyProfile.diff`), initial.diff + 2, "keyboard expansion computes only the newly opened row's diff");

  await evaluate(page, `document.querySelector('#recordWindowPane-history [data-history-compare-clear]').click()`);
  assert.deepEqual(await evaluate(page, `({ ...window.__historyProfile })`), { timeline: initial.timeline, diff: initial.diff + 2 }, "a later rerender reuses the expanded rows' diffs too");
});
