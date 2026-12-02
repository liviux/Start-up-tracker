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

test("tag usage drilldown expands every record group and opens linked records in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Tag usage browser");
  const tagId = "tag-usage-demo";
  const global = await sendJson(`${server.url}api/global/operations`, "PATCH", {
    operations: [
      { type: "upsert", section: "tags", id: tagId, baseRevision: 0, value: { id: tagId, label: "Tag usage demo", description: "A tag with linked records." } },
      { type: "upsert", section: "campaigns", id: "tag-usage-campaign", baseRevision: 0, value: { id: "tag-usage-campaign", name: "Tag usage campaign", status: "active", tags: [tagId] } },
    ],
  });
  assert.equal(global.status, 200, await global.text());

  const targetOperations = Array.from({ length: 26 }, (_, index) => {
    const suffix = String(index + 1).padStart(2, "0");
    return {
      type: "upsert", section: "items", id: `tag-usage-target-${suffix}`, baseRevision: 0,
      value: { id: `tag-usage-target-${suffix}`, name: `Tag usage target ${suffix}`, organization: "Example company", status: "lead", priority: index === 25 ? "Very High" : "Medium", tags: [tagId] },
    };
  });
  const seeded = await saveOperations(server.url, startup.id, [
    ...targetOperations,
    { type: "upsert", section: "programs", id: "tag-usage-program", baseRevision: 0, value: { id: "tag-usage-program", name: "Tag usage program", organization: "Example program", status: "planned", tags: [tagId] } },
    { type: "upsert", section: "funding", id: "tag-usage-funding", baseRevision: 0, value: { id: "tag-usage-funding", name: "Tag usage funding", organization: "Example fund", status: "researching", tags: [tagId] } },
    { type: "upsert", section: "mediaItems", id: "tag-usage-media", baseRevision: 0, value: { id: "tag-usage-media", title: "Tag usage media", type: "document", sourceType: "url", externalPath: "https://example.com/tag-usage.pdf", tags: [tagId], notes: "Browser fixture", pinned: false } },
    { type: "upsert", section: "feedbackItems", id: "tag-usage-feedback", baseRevision: 0, value: { id: "tag-usage-feedback", title: "Tag usage feedback", type: "bug-report", status: "new", description: "Browser fixture", tags: [tagId] } },
  ]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="tags"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="tags"]').getAttribute("aria-selected") === "true" && document.querySelector('#tagList [data-tag-id="${tagId}"]') !== null`)), true, "the tagged record appears in Extra > Tags");

  await evaluate(page, `document.querySelector('#tagList [data-tag-id="${tagId}"] [data-tag-action="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#tagList [data-tag-id="${tagId}"] input[data-tag-rename-input]') !== null`)), true, "the tag usage details become available while editing");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-targets:${tagId}"] .linked-target-count')?.textContent.trim() === '26'`), 10_000, 100), true, "tag usage counts load from the saved startup records");

  const expand = async (group) => {
    const selector = `[data-linked-target-toggle="tag-${group}:${tagId}"]`;
    await evaluate(page, `document.querySelector(${JSON.stringify(selector)}).click()`);
    assert.equal(await waitFor(() => evaluate(page, `document.querySelector(${JSON.stringify(selector)})?.getAttribute("aria-expanded") === "true"`)), true, `${group} usage expands`);
  };
  const sectionHasText = (group, text) => evaluate(page, `(() => {
    const toggle = document.querySelector('[data-linked-target-toggle="tag-${group}:${tagId}"]');
    return toggle?.parentElement.textContent.includes(${JSON.stringify(text)}) || false;
  })()`);

  await expand("targets");
  assert.equal(await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-targets:${tagId}"] .linked-target-count').textContent.trim()`), "26", "the target usage count includes every tagged target");
  assert.equal(await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-targets:${tagId}"]').parentElement.querySelectorAll('.linked-target-item').length`), 25, "the first target page shows 25 records");
  assert.equal(await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-targets:${tagId}"]').parentElement.querySelector('[data-target-action="edit-details"]')?.dataset.id`), "tag-usage-target-26", "expanded target usage stays sorted by priority");
  const targetNext = `[data-tag-usage-page="${tagId}:targets"][data-tag-usage-page-number="2"]`;
  await evaluate(page, `document.querySelector(${JSON.stringify(targetNext)}).click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-targets:${tagId}"]').parentElement.querySelectorAll('.linked-target-item').length === 1`)), true, "the next page shows the remaining target");
  const finalTargetId = await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-targets:${tagId}"]').parentElement.querySelector('[data-target-action="edit-details"]')?.dataset.id`);
  assert.match(finalTargetId, /^tag-usage-target-\d{2}$/);
  await evaluate(page, `document.querySelector('[data-target-action="edit-details"][data-id="${finalTargetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').getAttribute('aria-selected') === 'true' && document.querySelector('[data-sp-row="${finalTargetId}"]')?.textContent.includes('Tag usage target')`)), true, "a target row navigates to and highlights its record in the Marketing pipeline");

  // The target drilldown navigates to the pipeline; return to Tags for the other usage groups.
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="tags"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#tagList [data-tag-id="${tagId}"] [data-tag-action="done"]') !== null`)), true, "the tag manager returns to its usage card");

  await expand("programs");
  assert.equal(await sectionHasText("programs", "Tag usage program"), true, "the program usage section lists the tagged record");
  await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-programs:${tagId}"]').parentElement.querySelector('[data-manager-open="program"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow').classList.contains('open') && document.querySelector('#recordWindowTitle').textContent === 'Tag usage program'`)), true, "a program row opens its record window");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-close]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#recordWindow').classList.contains('open')`)), true, "the program record window closes");

  await expand("funding");
  assert.equal(await sectionHasText("funding", "Tag usage funding"), true, "the funding usage section lists the tagged record");
  await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-funding:${tagId}"]').parentElement.querySelector('[data-manager-open="funding"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow').classList.contains('open') && document.querySelector('#recordWindowTitle').textContent === 'Tag usage funding'`)), true, "a funding row opens its record window");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-close]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#recordWindow').classList.contains('open')`)), true, "the funding record window closes");

  await expand("campaigns");
  assert.equal(await sectionHasText("campaigns", "Tag usage campaign"), true, "the shared campaign usage section lists its campaign");
  await expand("feedback");
  assert.equal(await sectionHasText("feedback", "Tag usage feedback"), true, "the feedback usage section lists its evidence");

  await expand("media");
  assert.equal(await sectionHasText("media", "Tag usage media"), true, "the media usage section lists its asset");
  await evaluate(page, `document.querySelector('[data-linked-target-toggle="tag-media:${tagId}"]').parentElement.querySelector('[data-linked-media-action="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="media"]').getAttribute('aria-selected') === 'true' && document.querySelector('#mediaList [data-media-id="tag-usage-media"] [data-media-field="title"]')?.value === 'Tag usage media'`)), true, "a media row opens its asset in the Media manager editor");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  const appScript = scripts.find((entry) => entry.url === appUrl);
  assert.ok(appScript, "the browser executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "public/app.js has executed V8 ranges");

  // c8 consumes the raw V8 ScriptCoverage shape; only coverage runs write browser data.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-tag-usage-browser.json`), JSON.stringify({ result: scripts }));
  }
});
