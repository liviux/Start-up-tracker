"use strict";

// Follow real global-search results into each supported local destination.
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

test("global search opens programs, funding and shared results in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Global search navigation");
  const records = [
    { section: "programs", id: "search-program", value: { id: "search-program", name: "Needle Program", organization: "Example program", status: "planned" } },
    { section: "funding", id: "search-funding", value: { id: "search-funding", name: "Needle Funding", organization: "Example fund" } },
    { section: "fundingRounds", id: "search-round", value: { id: "search-round", name: "Needle Round", stage: "Seed" } },
    { section: "feedbackItems", id: "search-feedback", value: { id: "search-feedback", title: "Needle Feedback", type: "bug-report", status: "new", description: "Search navigation fixture." } },
    { section: "mediaItems", id: "search-media", value: { id: "search-media", title: "Needle Media", type: "document", sourceType: "url", externalPath: "https://example.com/needle-media.pdf" } },
  ];
  const seeded = await saveOperations(server.url, startup.id, records.map(({ section, id, value }) => ({ type: "upsert", section, id, baseRevision: 0, value })));
  assert.equal(seeded.status, 200, await seeded.text());
  const shared = await sendJson(`${server.url}api/global/operations`, "PATCH", {
    operations: [
      { type: "upsert", section: "campaigns", id: "search-campaign", baseRevision: 0, value: { id: "search-campaign", name: "Needle Campaign" } },
      { type: "upsert", section: "tags", id: "needles", baseRevision: 0, value: { id: "needles", label: "needles", description: "Global search fixture." } },
      { type: "upsert", section: "aiAccounts", id: "search-ai", baseRevision: 0, value: { id: "search-ai", name: "Needle AI Account", kind: "subscription" } },
      { type: "upsert", section: "prompts", id: "search-prompt", baseRevision: 0, value: { id: "search-prompt", name: "Needle Prompt", body: "Search navigation fixture." } },
      { type: "upsert", section: "dailyLinks", id: "search-link", baseRevision: 0, value: { id: "search-link", title: "Needle Research Link", url: "https://example.com/needle-research", description: "Search navigation fixture." } },
    ],
  });
  assert.equal(shared.status, 200, await shared.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker and search controls boot");

  async function openResult(query, type, id) {
    await evaluate(page, `document.querySelector("#globalSearchToggle").click()`);
    await evaluate(page, `(() => {
      const input = document.querySelector("#globalSearchInput");
      input.value = ${JSON.stringify(query)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    const selector = `#globalSearchList [data-global-search-type="${type}"][data-global-search-id="${id}"]`;
    assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector(${JSON.stringify(selector)}))`), 6_000, 100), true, `${query} returns a ${type} result`);
    await evaluate(page, `document.querySelector(${JSON.stringify(selector)}).click()`);
  }

  async function closeRecordWindow() {
    await evaluate(page, `document.querySelector("#recordWindow [data-rw-close]").click()`);
    assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#recordWindow").classList.contains("open")`)), true, "the clean record window closes");
  }

  await openResult("Néedle__Program", "program", "search-program");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector('#recordWindow [data-rw-section]').dataset.section === "po"`)), true, "a program result opens the Programs record window");
  await closeRecordWindow();

  await openResult("Needle Funding", "funding", "search-funding");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector('#recordWindow [data-rw-section]').dataset.section === "fu"`)), true, "a funding result opens the Funding record window");
  await closeRecordWindow();

  await openResult("Needle Round", "funding-round", "search-round");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="funding"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#fundingRoundList [data-round-id="search-round"]'))`)), true, "a funding-round result selects its round in Funding");

  await openResult("Needle Campaign", "campaign", "search-campaign");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="campaigns"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#campaignList [data-campaign-id="search-campaign"]'))`)), true, "a campaign result opens and reveals its campaign");

  await openResult("Needle Research Link", "daily-link", "search-link");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="research"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#dailyGroups [data-daily-id="search-link"] [data-daily-field="title"]'))`)), true, "a research-link result opens its inline editor");

  await openResult("Needle AI Account", "ai-account", "search-ai");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="ai"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#aiGroups [data-ai-id="search-ai"] [data-ai-field="name"]'))`)), true, "an AI account result opens its inline editor");

  await openResult("Needle Prompt", "prompt", "search-prompt");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="prompts"]').getAttribute("aria-selected") === "true" && document.querySelector("#extraSubpagePrompts").style.display !== "none"`)), true, "a prompt result opens the Prompts page");

  await openResult("Needle Feedback", "feedback", "search-feedback");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="feedback"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#feedbackList [data-feedback-id="search-feedback"] [data-feedback-field="title"]'))`)), true, "a feedback result opens its evidence editor");

  await openResult("Needle Media", "media", "search-media");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="media"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#mediaList [data-media-id="search-media"] [data-media-field="title"]'))`)), true, "a media result opens its inline editor");

  await openResult("needles", "tag", "needles");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="tags"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#tagList [data-tag-id="needles"]'))`)), true, "a tag result opens the Tags manager and locates its definition");

  await openResult("Launches and listings", "category", "mk.launches");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').getAttribute("aria-selected") === "true" && document.querySelector('#pipelineView [data-taxonomy-tab="mk.launches"]')?.getAttribute("aria-selected") === "true"`)), true, "a category result selects its Marketing taxonomy tab");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appScript = scripts.find((script) => script.url === pathToFileURL(path.join(PUBLIC, "app.js")).href);
  assert.ok(appScript, "Chromium executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "the navigation workflow contributed browser execution ranges");
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-global-search.json`), JSON.stringify({ result: scripts }));
  }
});
