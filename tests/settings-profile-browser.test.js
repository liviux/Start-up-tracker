"use strict";

// Exercise the real Settings profile and appearance flows in an isolated app.
// Ordinary `npm test` skips when Chromium is absent; `npm run coverage` requires it.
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

test("Settings edits a startup profile and persists appearance in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Settings browser test");
  const seededProfile = await saveOperations(server.url, startup.id, [{
    type: "replaceSection",
    section: "profile",
    value: { oneLiner: "Robotics for warehouses" },
    baseRevision: 0,
  }]);
  assert.equal(seededProfile.status, 200, await seededProfile.text());
  const pageUrl = new URL(`/s/${startup.id}/`, server.url).href;
  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: pageUrl });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelector("#saveStateLabel")?.classList.contains("synced") && document.querySelector("#settingsButton")`), 15_000, 100), true, "the startup page finishes its initial sync and Settings code loads");
  await evaluate(page, `document.querySelector("#settingsButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsPanel").open && document.querySelector("#settingsContent .settings-section-profile input[maxlength='160']")`), 10_000, 100), true, "Settings opens on the Startup profile");

  await evaluate(page, `(() => {
    const oneLiner = document.querySelector('#settingsContent .settings-section-profile input[maxlength="160"]');
    oneLiner.value = "Robotics for small teams";
    oneLiner.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  const stateUrl = new URL(`api/s/${startup.id}/state`, server.url);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const payload = await response.json();
    return payload.state?.profile?.oneLiner === "Robotics for small teams";
  }, 10_000, 100), true, "the profile edit reaches the isolated startup database");

  await evaluate(page, `document.querySelector('#settingsNav [data-settings-section="appearance"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.settings-section-appearance .settings-theme-grid input[value="ledger"]'))`)), true, "the Appearance section renders its controls");
  await evaluate(page, `(() => {
    const dark = document.querySelector('.settings-section-appearance input[type="radio"][value="dark"]');
    dark.checked = true;
    dark.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  const settingsUrl = new URL("api/settings", server.url);
  assert.equal(await waitFor(async () => {
    const response = await fetch(settingsUrl);
    const payload = await response.json();
    return payload.settings.appearance?.mode === "dark";
  }, 10_000, 100), true, "the selected mode reaches the isolated shared settings store");

  await evaluate(page, `(() => {
    const ledger = document.querySelector('.settings-section-appearance .settings-theme-grid input[value="ledger"]');
    ledger.checked = true;
    ledger.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.documentElement.dataset.theme === "dark" && document.documentElement.dataset.taste === "ledger"`), 10_000, 100), true, "the chosen appearance applies to the live page");

  let storedAppearance;
  assert.equal(await waitFor(async () => {
    const response = await fetch(settingsUrl);
    const payload = await response.json();
    storedAppearance = payload.settings?.appearance;
    return storedAppearance?.mode === "dark" && storedAppearance?.theme === "ledger";
  }, 10_000, 100), true, `the appearance settings reach the isolated shared settings store: ${JSON.stringify(storedAppearance)}`);

  await page.send("Page.navigate", { url: pageUrl });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && document.documentElement.dataset.theme === "dark" && document.documentElement.dataset.taste === "ledger" && typeof window.StartupTrackerPage === "object" && document.querySelector("#saveStateLabel")?.classList.contains("synced")`), 15_000, 100), true, "the saved appearance is restored after reloading the app and initial sync");
  await evaluate(page, `document.querySelector("#settingsButton").click()`);
  await evaluate(page, `document.querySelector('#settingsNav [data-settings-section="profile"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#settingsContent .settings-section-profile input[maxlength="160"]')?.value === "Robotics for small teams"`)), true, "the saved profile is restored in Settings after reloading");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const settingsScript = scripts.find((script) => script.url === pathToFileURL(path.join(PUBLIC, "js/settings.js")).href);
  assert.ok(settingsScript, "the browser executed public/js/settings.js");
  assert.ok(settingsScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "Settings code has executed V8 ranges");

  // c8 accepts this raw V8 ScriptCoverage shape and merges it with Node coverage.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-settings-browser.json`), JSON.stringify({ result: scripts }));
  }
});
