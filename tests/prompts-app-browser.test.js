"use strict";

// Exercise the app.js Prompts and agent hooks end to end in an isolated Chromium page.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { createStartup, sendJson } = require("./helpers/api");
const { findChrome, launchChrome, openPage, evaluate, waitFor } = require("../tools/theme-previews.js");

const chromePath = findChrome();
const requireBrowser = process.env.STARTUP_TRACKER_REQUIRE_BROWSER === "1";
const PUBLIC = path.resolve(__dirname, "../public");
const FAKE_AGENT = path.join(__dirname, "fixtures/fake-acp-agent.js");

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

async function addFakeAgent(url) {
  const custom = { command: process.execPath, args: [FAKE_AGENT] };
  const preview = await sendJson(`${url}api/agents/harnesses`, "POST", { custom, name: "Chromium fake", preview: true });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).preview, `${process.execPath} ${FAKE_AGENT}`);
  const created = await sendJson(`${url}api/agents/harnesses`, "POST", { custom, name: "Chromium fake", confirmed: true });
  assert.equal(created.status, 201);
  const { harness } = await created.json();
  const updated = await sendJson(`${url}api/agents/harnesses/${harness.id}`, "PATCH", { policy: "allow" });
  assert.equal(updated.status, 200);
  const checked = await sendJson(`${url}api/agents/harnesses/${harness.id}/check`, "POST", {});
  assert.equal(checked.status, 200);
  const result = await checked.json();
  assert.equal(result.check.state, "ready", result.check.message);
  return result.harness;
}

async function requestJson(url) {
  const response = await fetch(url);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

test("Prompts runs, agent hooks and checked imports work together in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Prompt integration startup");
  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the app and its startup page load");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="prompts"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptsPage [data-prompt-view="preview"]'))`)), true, "app.js mounts Prompts inside Extra");

  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-view="setup"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptsPage [data-prompt-action="open-profile"]'))`)), true, "the built-in prompt shows its profile hook");
  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-action="open-profile"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#settingsPanel')?.open && Boolean(document.querySelector('.settings-section-profile'))`)), true, "Prompts opens the startup profile in Settings");
  await evaluate(page, `document.querySelector('#settingsClose').click()`);

  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-action="new-prompt"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptsPage [data-draft-body]'))`)), true, "a prompt draft opens from the setup panel");
  await evaluate(page, `(() => {
    const name = document.querySelector('#promptsPage [data-draft-name]');
    const body = document.querySelector('#promptsPage [data-draft-body]');
    name.value = "Chromium integration prompt";
    body.value = "JSON for {{STARTUP_NAME}}";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    body.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('#promptsPage [data-prompt-action="save-prompt"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#promptsPage [data-preview-content]')?.textContent.includes("JSON for Prompt integration startup")`)), true, "the app saves shared prompt edits and renders the startup name");

  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-action="copy"]').click()`);
  assert.equal(await waitFor(async () => {
    const body = await requestJson(new URL(`api/agent-tokens?startupId=${startup.id}`, server.url));
    return body.tokens?.some((token) => token.label === "Prompt token" || token.scope === "prompt");
  }, 10_000, 100), true, "copying an agent prompt creates a scoped token through app.js");

  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-action="run-with"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.agent-run-dialog [data-dialog-action="settings"]'))`)), true, "the run dialog offers Settings when no agent is configured");
  await evaluate(page, `document.querySelector('.agent-run-dialog [data-dialog-action="settings"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#settingsPanel')?.open && Boolean(document.querySelector('.settings-section-agents'))`)), true, "the agent hook opens AI agent settings");
  await evaluate(page, `document.querySelector('#settingsClose').click()`);

  const harness = await addFakeAgent(server.url);
  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-action="run-with"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.agent-run-dialog form button[type="submit"]:not([disabled])'))`)), true, "the prompt has no unresolved variables and can run");
  await evaluate(page, `document.querySelector('.agent-run-dialog form button[type="submit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#promptsPage [data-prompt-view="runs"]')?.getAttribute("aria-selected") === "true"`)), true, "app.js opens the new run in the Prompts Runs tab");

  const listUrl = new URL(`api/s/${startup.id}/agent-runs`, server.url);
  let run;
  assert.equal(await waitFor(async () => {
    const result = await requestJson(listUrl);
    run = result.runs?.find((entry) => entry.title === "Chromium integration prompt");
    return Boolean(run);
  }, 10_000, 100), true, "the app submits the selected prompt to the configured agent");
  const runUrl = new URL(`api/agent-runs/${run.id}`, server.url);
  assert.equal(await waitFor(async () => {
    const result = await requestJson(runUrl);
    run = result.run;
    return ["done", "failed", "cancelled", "interrupted"].includes(run.status);
  }, 30_000, 100), true, "the fake agent finishes the browser run");
  assert.equal(run.status, "done", JSON.stringify(run.error));
  assert.match(run.jsonFallback, /Fake directory/);
  assert.equal(run.harnessId, harness.id);

  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptRunsMount [data-run-action="import"]'))`)), true, "the run view offers its JSON result to Prompts");
  await evaluate(page, `document.querySelector('#promptRunsMount [data-run-action="import"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptsPage [data-import-text]'))`)), true, "the agent hook opens Import AI results");
  const importState = await evaluate(page, `(() => {
    const input = document.querySelector('#promptsPage [data-import-text]');
    return {
      value: input?.value || "",
      textContent: input?.textContent || "",
      activeTab: document.querySelector('[data-app-tab="extra"]')?.dataset.activeSubtab || "",
      selectedView: document.querySelector('#promptsPage [data-prompt-view="preview"]')?.getAttribute("aria-selected") || "",
      dialog: Boolean(document.querySelector('#promptsPage .prompt-import')),
      runTitle: document.querySelector('#promptRunsMount .agent-run-title h3')?.textContent || "",
    };
  })()`);
  assert.match(importState.value, /Fake directory/, `the agent hook opens Import AI results with the run output; run fallback: ${run.jsonFallback}; browser state: ${JSON.stringify(importState)}`);
  assert.equal(await evaluate(page, `document.querySelector('#promptsPage [data-import-row="0"]')?.checked`), true, "app.js validates and selects the import row");
  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-action="import-apply"]').click()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(new URL(`api/s/${startup.id}/state`, server.url));
    const body = await response.json();
    return body.state?.items?.some((entry) => entry.name === "Fake directory");
  }, 15_000, 100), true, "the imported result is saved through the app's state sync");

  await evaluate(page, `document.querySelector('#promptsPage [data-prompt-view="runs"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptRunsMount [data-open-run="${run.id}"]'))`)), true, "the Runs tab lists the completed prompt run");
  await evaluate(page, `document.querySelector('#promptRunsMount [data-open-run="${run.id}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptRunsMount [data-run-action="again"]'))`)), true, "the run view exposes the wired run-again hook");
  await evaluate(page, `document.querySelector('#promptRunsMount [data-run-action="again"]').click()`);
  let runs;
  assert.equal(await waitFor(async () => {
    const result = await requestJson(listUrl);
    runs = result.runs || [];
    return runs.length === 2;
  }, 10_000, 100), true, "run again starts a second run through app.js");
  const repeated = runs.find((entry) => entry.id !== run.id);
  assert.equal(await waitFor(async () => {
    const result = await requestJson(new URL(`api/agent-runs/${repeated.id}`, server.url));
    return ["done", "failed", "cancelled", "interrupted"].includes(result.run.status);
  }, 30_000, 100), true, "the repeated run finishes");
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#promptRunsMount .agent-runs-table tr.is-open [data-open-run="${repeated.id}"]'))`)), true, "the run-again hook opens the new run in the Runs list");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  const appScript = scripts.find((entry) => entry.url === appUrl);
  assert.ok(appScript, "Chromium executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "app.js recorded executed function ranges");
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-prompts-app.json`), JSON.stringify({ result: scripts }));
  }
});
