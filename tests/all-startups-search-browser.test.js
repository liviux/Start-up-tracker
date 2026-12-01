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

function hasExecutedCode(script) {
  return script?.functions.some((fn) => fn.ranges.some((range) => range.count > 0));
}

test("all-startups search opens another startup's target in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const source = await createStartup(server.url, "Search source startup");
  const destination = await createStartup(server.url, "Search destination startup");
  const targetId = "all-search-browser-target";
  const targetName = "Cross-startup search target";
  const seeded = await saveOperations(server.url, destination.id, [{
    type: "upsert",
    section: "items",
    id: targetId,
    baseRevision: 0,
    value: {
      id: targetId,
      name: targetName,
      organization: "Destination startup",
      status: "new",
      nextAction: "Review the search result",
      tags: [],
    },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${source.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the source startup shell and app boot load");
  assert.equal(await evaluate(page, `document.querySelector("#breadcrumbStartup").textContent`), source.name, "the search starts in the source startup");
  await evaluate(page, `document.querySelector("#globalSearchToggle").click()`);
  await evaluate(page, `(() => {
    const input = document.querySelector("#globalSearchInput");
    input.value = ${JSON.stringify(targetName)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await evaluate(page, `document.querySelector('[data-search-scope="all"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#globalSearchList [data-all-search-index="0"] .global-search-result-title')?.textContent === ${JSON.stringify(targetName)}`)), true, "All startups search finds the target outside the source startup");
  assert.equal(await evaluate(page, `document.querySelector('#globalSearchList [data-all-search-index="0"] .startup-chip-name')?.textContent`), destination.name, "the result identifies its startup");

  const origin = new URL(server.url).origin;
  const { result: searchCoverage } = await page.send("Profiler.takePreciseCoverage");
  const searchScripts = localScripts(searchCoverage, origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  assert.ok(hasExecutedCode(searchScripts.find((entry) => entry.url === appUrl)), "public/app.js executed the all-startups search");

  await evaluate(page, `document.querySelector('#globalSearchList [data-all-search-index="0"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `location.pathname === ${JSON.stringify(`/s/${destination.id}/`)} && window.StartupTrackerStartups?.current?.()?.id === ${JSON.stringify(destination.id)}`), 15_000, 100), true, "selecting the result switches to its startup");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(targetName)}`)), true, "the destination startup opens the matching target");
  assert.equal(await evaluate(page, `document.querySelector("#breadcrumbStartup").textContent`), destination.name, "the page identity changes with the startup");
  assert.equal(await waitFor(async () => {
    const response = await fetch(new URL(`api/s/${destination.id}/state`, server.url));
    const state = await response.json();
    return state.state.items.some((item) => item.id === targetId && item.name === targetName);
  }), true, "the opened record is stored in the destination startup");

  const { result: destinationCoverage } = await page.send("Profiler.takePreciseCoverage");
  const destinationScripts = localScripts(destinationCoverage, origin);
  assert.ok(hasExecutedCode(destinationScripts.find((entry) => entry.url === appUrl)), "public/app.js executed the destination record route");
  const startupUrl = pathToFileURL(path.join(PUBLIC, "js/startups.js")).href;
  assert.ok(hasExecutedCode(destinationScripts.find((entry) => entry.url === startupUrl)), "public/js/startups.js executed during startup selection");

  // c8 reads raw V8 ScriptCoverage. Keep each document's first-party snapshot
  // so it can merge search results with the destination startup route.
  if (process.env.NODE_V8_COVERAGE) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    for (const [suffix, scripts] of [["search", searchScripts], ["destination", destinationScripts]]) {
      if (scripts.length) {
        fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-all-startups-${suffix}.json`), JSON.stringify({ result: scripts }));
      }
    }
  }
});
