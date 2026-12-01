"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { createStartup, saveOperations, sendJson } = require("./helpers/api");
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

test("the Tags manager renames a shared tag across startups and campaigns in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const one = await createStartup(server.url, "Tags browser one");
  const two = await createStartup(server.url, "Tags browser two");
  const global = await sendJson(`${server.url}api/global/operations`, "PATCH", {
    operations: [
      { type: "upsert", section: "tags", id: "launch", baseRevision: 0, value: { id: "launch", label: "launch", description: "Launch work." } },
      { type: "upsert", section: "campaigns", id: "shared-campaign", baseRevision: 0, value: { id: "shared-campaign", name: "Spring launch", tags: ["launch"] } },
    ],
  });
  assert.equal(global.status, 200, await global.text());
  const firstRecord = await saveOperations(server.url, one.id, [{
    type: "upsert", section: "items", id: "launch-target", baseRevision: 0,
    value: { id: "launch-target", name: "Launch target", organization: "Example startup", tags: ["launch"] },
  }]);
  assert.equal(firstRecord.status, 200, await firstRecord.text());
  const secondRecord = await saveOperations(server.url, two.id, [{
    type: "upsert", section: "programs", id: "launch-program", baseRevision: 0,
    value: { id: "launch-program", name: "Launch program", organization: "Example program", status: "planned", tags: ["launch"] },
  }]);
  assert.equal(secondRecord.status, 200, await secondRecord.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${one.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="extra"]').getAttribute("aria-selected") === "true"`)), true, "Extra opens");
  await evaluate(page, `document.querySelector('[data-extra-tab="tags"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="tags"]').getAttribute("aria-selected") === "true" && document.querySelector('#tagList [data-tag-id="launch"]') !== null`)), true, "the shared tag appears in the Tags manager");

  await evaluate(page, `document.querySelector('#tagList [data-tag-id="launch"] [data-tag-action="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#tagList [data-tag-id="launch"] input[data-tag-rename-input]') !== null`)), true, "the tag edit controls open");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#tagList [data-tag-id="launch"] .tag-startup-usage')?.textContent.includes("Tags browser two")`)), true, "the manager shows usage from another startup");
  await evaluate(page, `(() => {
    const input = document.querySelector('#tagList [data-tag-rename-input="launch"]');
    input.value = "release";
    document.querySelector('#tagList [data-tag-id="launch"] [data-tag-action="rename"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#tagList [data-tag-id="release"]') !== null && document.querySelector('#tagList [data-tag-id="launch"]') === null`), 10_000, 100), true, "the manager shows the renamed tag");

  assert.equal(await waitFor(async () => {
    const [oneState, twoState, globalState] = await Promise.all([
      stateAt(server.url, one.id),
      stateAt(server.url, two.id),
      fetch(new URL("api/global", server.url)).then((response) => response.json()).then((body) => body.state),
    ]);
    return oneState.items.some((item) => item.id === "launch-target" && item.tags.includes("release"))
      && twoState.programs.some((program) => program.id === "launch-program" && program.tags.includes("release"))
      && globalState.campaigns.some((campaign) => campaign.id === "shared-campaign" && campaign.tags.includes("release"))
      && globalState.tags.some((tag) => tag.id === "release")
      && !globalState.tags.some((tag) => tag.id === "launch");
  }, 10_000, 100), true, "the rename reaches every startup and shared campaign in the isolated database");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/api.js"]) {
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
