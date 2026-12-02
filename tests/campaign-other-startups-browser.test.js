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

function hasExecutedCode(script) {
  return script?.functions.some((fn) => fn.ranges.some((range) => range.count > 0));
}

test("a campaign lists and opens a target from another startup in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const source = await createStartup(server.url, "Campaign source startup");
  const destination = await createStartup(server.url, "Campaign destination startup");
  const campaignId = "campaign-other-startups-browser";
  const targetId = "campaign-other-startups-target";
  const localTargetId = "campaign-local-startups-target";
  const campaign = {
    id: campaignId,
    name: "Cross-startup campaign",
    status: "active",
    goal: "Track a campaign across two workspaces.",
    hypothesis: "",
    successMetric: "",
    description: "Isolated Chromium integration fixture.",
    startDate: "",
    endDate: "",
    tags: [],
  };
  const globalSave = await sendJson(`${server.url}api/global/operations`, "PATCH", {
    protocolVersion: 3,
    operations: [{ type: "upsert", section: "campaigns", id: campaignId, baseRevision: 0, value: campaign }],
  });
  assert.equal(globalSave.status, 200, await globalSave.text());

  for (const [startup, id, name] of [
    [source, localTargetId, "Target in source startup"],
    [destination, targetId, "Target in destination startup"],
  ]) {
    const saved = await saveOperations(server.url, startup.id, [{
      type: "upsert",
      section: "items",
      id,
      baseRevision: 0,
      value: {
        id,
        name,
        organization: startup.name,
        status: "new",
        nextAction: "Open the campaign result",
        campaignId,
        tags: [],
      },
    }]);
    assert.equal(saved.status, 200, await saved.text());
  }

  const localRelated = await saveOperations(server.url, source.id, [
    {
      type: "upsert", section: "programs", id: "campaign-local-program", baseRevision: 0,
      value: { id: "campaign-local-program", name: "Local program", campaignId, tags: [] },
    },
    {
      type: "upsert", section: "funding", id: "campaign-local-funding", baseRevision: 0,
      value: { id: "campaign-local-funding", name: "Local funding", campaignId, tags: [] },
    },
  ]);
  assert.equal(localRelated.status, 200, await localRelated.text());

  const combined = await (await fetch(new URL(`api/all/campaign-targets?campaign=${campaignId}`, server.url))).json();
  assert.equal(combined.targets.length, 4, "targets, programs and funding records from both startups are linked to the shared campaign");

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${source.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the source startup app boots");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="campaigns"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#campaignList [data-campaign-id="${campaignId}"]')?.querySelector(".manager-card-header strong")?.textContent === "Cross-startup campaign"`)), true, "the shared campaign appears in Extra");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#campaignList [data-campaign-id="${campaignId}"] .manager-card-header .meta-item')?.textContent.trim() === "3 targets"`)), true, "the campaign count includes its local target, program and funding record");
  assert.equal(await evaluate(page, `Boolean(document.querySelector('#campaignList [data-campaign-id="${campaignId}"] [data-manager-open="program"][data-id="campaign-local-program"]'))`), true, "the linked program appears under the campaign");
  assert.equal(await evaluate(page, `Boolean(document.querySelector('#campaignList [data-campaign-id="${campaignId}"] [data-manager-open="funding"][data-id="campaign-local-funding"]'))`), true, "the linked funding record appears under the campaign");
  await evaluate(page, `document.querySelector('#campaignList [data-campaign-id="${campaignId}"] [data-linked-target-toggle^="campaign-targets:"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#campaignList [data-campaign-id="${campaignId}"] [data-target-action="edit-details"][data-id="${localTargetId}"]'))`)), true, "expanding the campaign shows its linked local target");
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#campaignList [data-campaign-id="${campaignId}"] .campaign-other-startups [data-campaign-other-open="${destination.id}"][data-id="${targetId}"]'))`)), true, "the campaign loads targets from other startups");
  assert.equal(await evaluate(page, `Array.from(document.querySelectorAll('#campaignList [data-campaign-id="${campaignId}"] .campaign-other-startups .linked-target-name')).map((node) => node.textContent).join(",")`), "Target in destination startup", "the other-startups list excludes the current startup's own target");
  assert.equal(await evaluate(page, `document.querySelector('#campaignList [data-campaign-id="${campaignId}"] .campaign-other-startups .startup-chip-name')?.textContent`), destination.name, "the listed target is labeled with its startup");

  const origin = new URL(server.url).origin;
  const { result: campaignCoverage } = await page.send("Profiler.takePreciseCoverage");
  const campaignScripts = localScripts(campaignCoverage, origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  assert.ok(hasExecutedCode(campaignScripts.find((entry) => entry.url === appUrl)), "public/app.js executed the cross-startup campaign flow");

  await evaluate(page, `document.querySelector('#campaignList .campaign-other-startups [data-campaign-other-open="${destination.id}"][data-id="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `location.pathname === ${JSON.stringify(`/s/${destination.id}/`)} && window.StartupTrackerStartups?.current?.()?.id === ${JSON.stringify(destination.id)}`), 15_000, 100), true, "selecting the target switches to its startup");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector("#recordWindowTitle").textContent === "Target in destination startup"`)), true, "the destination target opens from the campaign");

  const { result: destinationCoverage } = await page.send("Profiler.takePreciseCoverage");
  const destinationScripts = localScripts(destinationCoverage, origin);
  assert.ok(hasExecutedCode(destinationScripts.find((entry) => entry.url === appUrl)), "public/app.js executed the destination record route");

  // c8 consumes raw V8 ScriptCoverage; save both documents after remapping
  // first-party browser URLs to their public/ source files.
  if (process.env.NODE_V8_COVERAGE) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    for (const [suffix, scripts] of [["campaign", campaignScripts], ["destination", destinationScripts]]) {
      if (scripts.length) {
        fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-campaign-other-startups-${suffix}.json`), JSON.stringify({ result: scripts }));
      }
    }
  }
});
