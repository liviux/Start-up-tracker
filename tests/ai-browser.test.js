"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { createStartup } = require("./helpers/api");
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

test("Extra AI account and current flow edits save in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "AI browser");
  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="ai"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="ai"]').getAttribute("aria-selected") === "true" && document.querySelector("#extraSubpageAi").style.display !== "none"`)), true, "Extra opens on its AI page");

  await evaluate(page, `document.querySelector('[data-extra-add="ai"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiGroups [data-ai-field="name"]'))`)), true, "Add subscription or API opens a new account for editing");
  const accountId = await evaluate(page, `document.querySelector('#aiGroups [data-ai-field="name"]').dataset.id`);
  await evaluate(page, `(() => {
    const card = document.querySelector('#aiGroups [data-ai-id="${accountId}"]');
    const fill = (selector, value, eventName = "input") => {
      const field = card.querySelector(selector);
      field.value = value;
      field.dispatchEvent(new Event(eventName, { bubbles: true }));
    };
    fill('[data-ai-field="name"]', "Browser AI API");
    fill('[data-ai-field="cost"]', "14.50");
    fill('[data-ai-field="costCurrency"]', "USD", "change");
    fill('[data-ai-field="models"]', "Test model");
    fill('[data-ai-field="details"]', "Use a test environment for integration checks.");
    fill('[data-ai-field="links"]', "Docs | https://example.com/docs; Dashboard | https://example.com/dashboard");
    fill('[data-ai-field="kind"]', "api", "change");
    card.querySelector('[data-ai-action="done"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const card = document.querySelector('#aiGroups [data-ai-id="${accountId}"]');
    return card?.classList.contains("read-only-card") && card?.querySelector(".ai-kind-badge")?.dataset.kind === "api" && card?.textContent.includes("Browser AI API") && card?.textContent.includes("Test model");
  })()`)), true, "the account renders under API access with its saved details");
  assert.equal(await evaluate(page, `Array.from(document.querySelectorAll('#aiGroups [data-ai-id="${accountId}"] a')).map((link) => link.getAttribute("href")).sort().join(",")`), "https://example.com/dashboard,https://example.com/docs", "the account keeps both normalized links");

  const stateUrl = new URL("api/global", server.url);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    const accounts = Array.isArray(state.state?.aiAccounts) ? state.state.aiAccounts : [];
    const account = accounts.find((entry) => entry.id === accountId);
    return account?.kind === "api" && account.name === "Browser AI API" && account.costCurrency === "USD" && account.models === "Test model" && account.links.length === 2;
  }, 10_000, 100), true, "the AI account reaches shared storage before current-flow edits begin");

  await evaluate(page, `window.__aiFlowAddBeforeFilter = document.querySelector('#aiFlowWrap [data-ai-flow-action="add"]')`);
  await evaluate(page, `(() => {
    const search = document.querySelector("#aiSearchInput");
    search.value = "Browser AI";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#aiGroups [data-ai-id]').length === 1`)), true, "the AI search finds the new account");
  assert.equal(await evaluate(page, `window.__aiFlowAddBeforeFilter === document.querySelector('#aiFlowWrap [data-ai-flow-action="add"]')`), true, "filtering accounts leaves the independent current-flow list in place");
  await evaluate(page, `(() => {
    const search = document.querySelector("#aiSearchInput");
    search.value = "no matching account";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#aiGroups .empty-state')?.textContent.length > 0`)), true, "the AI page shows its no-match state");
  await evaluate(page, `(() => {
    const search = document.querySelector("#aiSearchInput");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiGroups [data-ai-id="${accountId}"]') && document.querySelector('#aiFlowWrap [data-ai-flow-action="add"]'))`)), true, "clearing the filter restores the account and flow controls");

  await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-action="add"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]'))`)), true, "Add item opens a current-flow row for editing");
  const flowId = await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]').dataset.id`);
  await evaluate(page, `(() => {
    const row = document.querySelector('#aiFlowWrap [data-ai-flow-id="${flowId}"]');
    const fill = (field, value) => {
      const input = row.querySelector('[data-ai-flow-field="' + field + '"]');
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    fill("subApi", "Browser integration account");
    fill("model", "Test model");
    fill("details", "Record a test route for the team.");
    row.querySelector('[data-ai-flow-field="subApi"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const row = document.querySelector('#aiFlowWrap [data-ai-flow-id="${flowId}"]');
    return row?.classList.contains("read-only-flow-card") && row?.textContent.includes("Browser integration account") && row?.textContent.includes("Test model") && row?.textContent.includes("Record a test route for the team.");
  })()`)), true, "the flow entry saves and returns to read-only mode");

  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    const accounts = Array.isArray(state.state?.aiAccounts) ? state.state.aiAccounts : [];
    const flowItems = Array.isArray(state.state?.aiFlow) ? state.state.aiFlow : [];
    const account = accounts.find((entry) => entry.id === accountId);
    const flow = flowItems.find((entry) => entry.id === flowId);
    return account?.kind === "api" && account.name === "Browser AI API" && account.costCurrency === "USD" && account.models === "Test model" && account.links.length === 2 && flow?.subApi === "Browser integration account" && flow.model === "Test model" && flow.details === "Record a test route for the team.";
  }, 10_000, 100), true, "AI account and current-flow changes persist to the isolated startup database");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  const appScript = scripts.find((entry) => entry.url === appUrl);
  assert.ok(appScript, "the browser executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "public/app.js has executed V8 ranges");

  // c8 consumes raw V8 ScriptCoverage; only coverage runs write browser data.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-ai-browser.json`), JSON.stringify({ result: scripts }));
  }
});
