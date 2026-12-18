"use strict";

// Uses an already installed Chromium only; npm test skips this smoke test when
// the browser resolver cannot find one. Test data stays in a throwaway home.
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

test("the main app creates, searches and edits a target in Chromium and contributes V8 coverage", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  const cacheDir = path.join(server.home, "cache");
  const fetchedAt = new Date().toISOString();
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, "exchange-rates.json"), JSON.stringify({
    // Deterministic test-only rates. The server is offline so the browser never
    // contacts an external exchange-rate service.
    "USD:RON": { from: "USD", to: "RON", rate: 5, date: fetchedAt.slice(0, 10), source: "Frankfurter", sourceUrl: "https://frankfurter.dev/", fetchedAt },
    "RON:USD": { from: "RON", to: "USD", rate: 0.2, date: fetchedAt.slice(0, 10), source: "Frankfurter", sourceUrl: "https://frankfurter.dev/", fetchedAt },
    "RON:EUR": { from: "RON", to: "EUR", rate: 0.2, date: fetchedAt.slice(0, 10), source: "Frankfurter", sourceUrl: "https://frankfurter.dev/", fetchedAt },
    "USD:EUR": { from: "USD", to: "EUR", rate: 0.9, date: fetchedAt.slice(0, 10), source: "Frankfurter", sourceUrl: "https://frankfurter.dev/", fetchedAt },
  }));
  const settingsResponse = await sendJson(`${server.url}api/settings`, "PATCH", { settings: { network: false } });
  assert.equal(settingsResponse.status, 200, "disable exchange-rate networking in the isolated test home");
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Browser smoke");
  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').getAttribute("aria-selected") === "true" && !document.querySelector('[data-app-view="pipeline"]').hidden`)), true, "the Marketing tab responds to a real click");
  await evaluate(page, `document.querySelector("#settingsButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsPanel").open`)), true, "Settings opens as a native dialog");
  await evaluate(page, `document.querySelector("#settingsClose").click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#settingsPanel").open`)), true, "Settings closes before editing the target");

  await evaluate(page, `document.querySelector('#pipelineView [data-sp-toggle="form"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#mkFormBody").classList.contains("collapsed")`)), true, "the add form opens");
  await evaluate(page, `document.querySelector('#taskForm [type="submit"]').click()`);
  assert.equal(await evaluate(page, `document.querySelector("#taskForm [data-sp-form-status]").textContent`), "Give the target a name first.", "the form rejects a missing name");
  await evaluate(page, `(() => {
    const form = document.querySelector("#taskForm");
    form.elements.name.value = "Browser smoke target";
    form.elements.organization.value = "Northwind Demo";
    form.elements.nextAction.value = "Draft launch copy";
    form.querySelector('[type="submit"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#taskRows [data-sp-row]")?.textContent.includes("Browser smoke target")`)), true, "the new target appears in the Marketing table");
  const targetId = await evaluate(page, `document.querySelector("#taskRows [data-sp-row]").dataset.spRow`);
  assert.equal(await evaluate(page, `(() => {
    document.querySelector('[data-app-tab="pipeline"]').click();
    const row = document.querySelector("#taskRows [data-sp-row]");
    document.querySelector('[data-app-tab="programs"]').click();
    document.querySelector('[data-app-tab="pipeline"]').click();
    return row === document.querySelector("#taskRows [data-sp-row]");
  })()`), true, "returning to an unchanged section keeps its rendered rows");

  await evaluate(page, `(() => {
    const search = document.querySelector('#pipelineView [data-sp-search]');
    search.value = "no matching target";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#pipelineView [data-sp-empty]").hidden === false`)), true, "the table shows its empty state for a non-matching search");
  await evaluate(page, `(() => {
    const search = document.querySelector('#pipelineView [data-sp-search]');
    search.value = "Northwind";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#taskRows [data-sp-row]")?.textContent.includes("Northwind Demo")`)), true, "search finds the target by organization");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens in the record window");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindow [data-field-input="name"]'))`)), true, "the Details tab renders the record fields");
  await evaluate(page, `(() => {
    const name = document.querySelector('#recordWindow [data-field-input="name"]');
    name.value = "Browser smoke target edited";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('#recordWindow [data-rw-save]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row="${targetId}"]')?.textContent.includes("Browser smoke target edited")`)), true, "saving Details updates the Marketing table");

  const stateUrl = new URL(`api/s/${startup.id}/state`, server.url);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    return state.state.items.some((item) => item.id === targetId && item.name === "Browser smoke target edited");
  }, 20_000, 100), true, "the create and edit reach the isolated server database");

  await evaluate(page, `document.querySelector("#globalSearchToggle").click()`);
  await evaluate(page, `(() => {
    const search = document.querySelector("#globalSearchInput");
    search.value = "Browser smoke target edited";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#globalSearchResults").hidden && document.querySelector('#globalSearchList [data-global-search-type]')?.textContent.includes("Browser smoke target edited")`)), true, "global search finds the saved target");
  await evaluate(page, `document.querySelector('#globalSearchList [data-global-search-type]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector("#recordWindowTitle").textContent.includes("Browser smoke target edited")`)), true, "a global search result opens the saved target");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-group="timeline"] > summary').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow [data-rw-group="timeline"]').open`)), true, "the target timeline expands");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-entry-add="timeline"][data-preset=""]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindow [data-rw-entry-form="timeline"]'))`)), true, "the timeline update form opens");
  await evaluate(page, `(() => {
    const form = document.querySelector('#recordWindow [data-rw-entry-form="timeline"]');
    const type = form.querySelector('[data-field-input="type"]');
    type.value = "meeting";
    type.dispatchEvent(new Event("change", { bubbles: true }));
    form.querySelector('[data-field-input="date"]').value = "2030-01-15";
    form.querySelector('[data-field-input="title"]').value = "Demo day follow-up";
    form.querySelector('[data-field-input="outcome"]').value = "They asked for a demo";
    form.querySelector('[data-field-input="nextAction"]').value = "Send demo video";
    form.querySelector('[data-rw-entry-save="timeline"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#recordWindow [data-rw-group="timeline"] .record-window-entry')?.textContent.includes("Demo day follow-up")`)), true, "the timeline lists the saved update");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-save]').click()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    const item = state.state.items.find((record) => record.id === targetId);
    return item?.timeline?.some((entry) => entry.title === "Demo day follow-up" && entry.outcome === "They asked for a demo") && item.nextAction === "Send demo video";
  }, 20_000, 100), true, "the timeline update and next action persist to the isolated server database");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-close]').click()`);

  for (const entry of [
    { tab: "programs", view: "#programsView", body: "#poFormBody", form: "#programForm", rows: "#programRows", name: "Accelerator demo", organization: "City Innovation demo" },
    { tab: "funding", view: "#fundingView", body: "#fuFormBody", form: "#fundingForm", rows: "#fundingRows", name: "Seed round demo", organization: "Northwind Angels demo" },
  ]) {
    await evaluate(page, `document.querySelector('[data-app-tab="${entry.tab}"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="${entry.tab}"]').getAttribute("aria-selected") === "true"`)), true, `the ${entry.tab} tab opens`);
    await evaluate(page, `document.querySelector('${entry.view} [data-sp-toggle="form"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("${entry.body}").classList.contains("collapsed")`)), true, `the ${entry.tab} form opens`);
    await evaluate(page, `(() => {
      const form = document.querySelector("${entry.form}");
      form.elements.name.value = ${JSON.stringify(entry.name)};
      form.elements.organization.value = ${JSON.stringify(entry.organization)};
      form.querySelector('[type="submit"]').click();
    })()`);
    assert.equal(await waitFor(() => evaluate(page, `document.querySelector("${entry.rows} [data-sp-row]")?.textContent.includes(${JSON.stringify(entry.name)})`)), true, `${entry.tab} creates and lists its target`);
  }

  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    return state.state.programs.some((item) => item.name === "Accelerator demo") && state.state.funding.some((item) => item.name === "Seed round demo");
  }, 20_000, 100), true, "Programs and Funding saves reach the isolated server database");

  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="campaigns"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="campaigns"]').getAttribute("aria-selected") === "true"`)), true, "the Campaigns page opens from Extra");
  await evaluate(page, `document.querySelector('[data-extra-add="campaigns"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.manager-layout[data-extra-form="campaigns"]').classList.contains("is-form-open")`)), true, "the campaign form opens");
  await evaluate(page, `(() => {
    document.querySelector("#campaignNameInput").value = "Browser smoke campaign";
    document.querySelector("#campaignGoalInput").value = "Track demo requests";
    document.querySelector('#campaignForm [type="submit"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#campaignList [data-campaign-id]')?.textContent.includes("Browser smoke campaign")`)), true, "the new campaign appears in the campaign list");
  const campaignId = await evaluate(page, `document.querySelector('#campaignList [data-campaign-id]').dataset.campaignId`);
  const globalUrl = new URL("api/global", server.url);
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    return Array.isArray(state.state.campaigns) && state.state.campaigns.some((campaign) => campaign.id === campaignId && campaign.goal === "Track demo requests");
  }, 20_000, 100), true, "the campaign is saved to shared data in the isolated home");

  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  await evaluate(page, `(() => {
    const search = document.querySelector('#pipelineView [data-sp-search]');
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await evaluate(page, `(() => {
    if (document.querySelector("#mkFormBody").classList.contains("collapsed")) document.querySelector('#pipelineView [data-sp-toggle="form"]').click();
    const form = document.querySelector("#taskForm");
    form.elements.name.value = "Browser smoke auxiliary";
    form.elements.organization.value = "Southwind Demo";
    form.elements.priority.value = "High";
    form.querySelector('[type="submit"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#taskRows [data-sp-row]')?.textContent.includes("Browser smoke auxiliary")`)), true, "a second target appears for table filtering and sorting");
  const auxiliaryId = await evaluate(page, `Array.from(document.querySelectorAll('#taskRows [data-sp-row]')).find((row) => row.textContent.includes("Browser smoke auxiliary")).dataset.spRow`);
  assert.equal(await evaluate(page, `Boolean(document.querySelector('#pipelineView [data-sp-priority]'))`), true, "the Marketing priority filter is available");
  await evaluate(page, `(() => {
    const filter = document.querySelector('#pipelineView [data-sp-priority]');
    filter.value = "High";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#taskRows [data-sp-row]').length === 1 && document.querySelector('#taskRows [data-sp-row]')?.dataset.spRow === "${auxiliaryId}"`)), true, "the priority filter shows only the High priority target");
  await evaluate(page, `(() => {
    const filter = document.querySelector('#pipelineView [data-sp-priority]');
    filter.value = "all";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#taskRows [data-sp-row]').length === 2`)), true, "clearing the priority filter restores both targets");
  await evaluate(page, `document.querySelector('#taskRows').closest('table').querySelector('[data-sp-sort="name"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-sp-sort="name"]').closest("th").getAttribute("aria-sort") !== "none"`)), true, "sorting by name marks the table header");
  const firstSort = await evaluate(page, `({ direction: document.querySelector('[data-sp-sort="name"]').closest("th").getAttribute("aria-sort"), ids: Array.from(document.querySelectorAll('#taskRows [data-sp-row]')).map((row) => row.dataset.spRow) })`);
  assert.ok(["ascending", "descending"].includes(firstSort.direction), "the sort direction is announced");
  assert.deepEqual(firstSort.ids.slice().sort(), [auxiliaryId, targetId].sort(), "the sort keeps both targets in the table");
  await evaluate(page, `document.querySelector('#taskRows').closest('table').querySelector('[data-sp-sort="name"]').click()`);
  const reverseSort = await evaluate(page, `({ direction: document.querySelector('[data-sp-sort="name"]').closest("th").getAttribute("aria-sort"), ids: Array.from(document.querySelectorAll('#taskRows [data-sp-row]')).map((row) => row.dataset.spRow) })`);
  assert.equal(reverseSort.direction, firstSort.direction === "ascending" ? "descending" : "ascending", "the second click reverses the announced sort direction");
  assert.deepEqual(reverseSort.ids, firstSort.ids.slice().reverse(), "the second click reverses the target order");
  await evaluate(page, `document.querySelector('#taskRows').closest('table').querySelector('[data-sp-sort="name"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#taskRows [data-sp-row="${targetId}"]') && document.querySelector('#taskRows [data-sp-row="${auxiliaryId}"]'))`)), true, "clearing sort restores both targets before campaign assignment");
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    return state.state.items.some((item) => item.id === auxiliaryId && item.priority === "High");
  }, 20_000, 100), true, "the filtered target is also saved to the isolated server database");
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#taskRows [data-sp-row="${targetId}"]'))`)), true, "the target is available to assign to the campaign");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens for campaign assignment");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindow [data-field-input="campaignId"] option[value="${campaignId}"]'))`)), true, "the new campaign is available in the target's Campaign field");
  await evaluate(page, `(() => {
    const campaign = document.querySelector('#recordWindow [data-field-input="campaignId"]');
    campaign.value = ${JSON.stringify(campaignId)};
    campaign.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector('#recordWindow [data-rw-save]').click();
  })()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    return state.state.items.some((item) => item.id === targetId && item.campaignId === campaignId);
  }, 20_000, 100), true, "the target's campaign assignment persists to its startup");
  await evaluate(page, `(() => {
    const shell = document.querySelector('#pipelineView [data-sp-statuses] .manager-focus-filter-shell');
    if (!shell.open) shell.querySelector("summary").click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#pipelineView [data-sp-statuses] .manager-focus-filter-shell').open`)), true, "the status filter opens");
  await evaluate(page, `document.querySelector('#pipelineView [data-sp-statuses] [data-group-id="planned"] .manager-focus-filter-summary').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#pipelineView [data-sp-empty]').hidden === false`)), true, "turning off the Planned group hides planned targets");
  await evaluate(page, `document.querySelector('#pipelineView [data-sp-statuses] [data-group-id="planned"] .manager-focus-filter-summary').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#taskRows [data-sp-row]').length === 2`)), true, "turning the Planned group back on restores the targets");
  await evaluate(page, `document.querySelector('#taskRows [data-sp-open="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")`)), true, "the target opens to update its status and tags");
  await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="details"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindow [data-field-input="status"] option[value="submitted"]') && document.querySelector('#recordWindow [data-field-input="tags"]'))`)), true, "the Details form exposes status and tags");
  await evaluate(page, `(() => {
    const group = document.querySelector('#recordWindow [data-rw-group="results"]');
    if (!group.open) group.querySelector("summary").click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindow [data-field-input="conversions"]'))`)), true, "the Results group exposes its Conversions field");
  await evaluate(page, `(() => {
    const status = document.querySelector('#recordWindow [data-field-input="status"]');
    status.value = "submitted";
    status.dispatchEvent(new Event("change", { bubbles: true }));
    const tags = document.querySelector('#recordWindow [data-field-input="tags"]');
    tags.value = "browser-smoke, partner";
    tags.dispatchEvent(new Event("change", { bubbles: true }));
    const conversions = document.querySelector('#recordWindow [data-field-input="conversions"]');
    conversions.value = "7";
    conversions.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector('#recordWindow [data-rw-save]').click();
  })()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    const item = state.state.items.find((record) => record.id === targetId);
    return item?.status === "submitted" && Array.isArray(item.tags) && item.tags.includes("browser-smoke") && item.tags.includes("partner") && item.details?.conversions === 7;
  }, 20_000, 100), true, "the status, tags and conversion count persist to the isolated server database");

  await evaluate(page, `document.querySelector('#pipelineView [data-sp-columns] .sp-columns > summary').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#pipelineView [data-sp-columns] .sp-columns').open`)), true, "the table Columns menu opens");
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#pipelineView [data-sp-column="field:conversions"]'))`)), true, "the menu offers the saved Conversions field");
  await evaluate(page, `(() => {
    const column = document.querySelector('#pipelineView [data-sp-column="field:conversions"]');
    if (!column.checked) column.click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#pipelineView [data-sp-head]').textContent.includes("Conversions") && document.querySelector('#taskRows [data-sp-row="${targetId}"] .sp-field-text')?.textContent === "7"`)), true, "adding the column shows the saved conversion count in the table");
  await evaluate(page, `document.querySelector('#pipelineView [data-sp-columns-reset]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#pipelineView [data-sp-head]').textContent.includes("Conversions") && !document.querySelector('#taskRows [data-sp-row="${targetId}"] .sp-field-text')`)), true, "resetting Columns returns the table to its standard fields");

  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="media"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="media"]').getAttribute("aria-selected") === "true"`)), true, "the Media page opens from Extra");
  await evaluate(page, `document.querySelector('[data-extra-add="media"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.manager-layout[data-extra-form="media"]').classList.contains("is-form-open")`)), true, "the media form opens");
  await evaluate(page, `(() => {
    const source = document.querySelector("#mediaSourceInput");
    source.value = "url";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    const picker = document.querySelector("#mediaTargetsInput .item-picker-input");
    picker.value = "Browser smoke target edited";
    picker.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#mediaPathLabel").hidden && Boolean(document.querySelector('#mediaTargetsInput [role="option"][data-key="mk:${targetId}"]'))`)), true, "URL fields show and the target appears in the Used in picker");
  await evaluate(page, `document.querySelector('#mediaTargetsInput [role="option"][data-key="mk:${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#mediaTargetsInput [data-kind="mk"] .item-picker-chip-title')?.textContent.includes("Browser smoke target edited")`)), true, "the target is selected as a media use");
  await evaluate(page, `(() => {
    document.querySelector("#mediaPathInput").value = "https://example.com/browser-smoke-asset.pdf";
    document.querySelector("#mediaTitleInput").value = "Browser smoke press kit";
    document.querySelector("#mediaTagsInput").value = "browser-smoke, launch";
    document.querySelector("#mediaNotesInput").value = "Fictional external asset used by the browser test.";
    document.querySelector('#mediaForm [type="submit"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#mediaList [data-media-id]')?.textContent.includes("Browser smoke press kit")`)), true, "the new media item appears in the Media list");
  const mediaId = await evaluate(page, `document.querySelector('#mediaList [data-media-id]').dataset.mediaId`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    const media = state.state.mediaItems.find((item) => item.id === mediaId);
    return media?.title === "Browser smoke press kit" && media.externalPath === "https://example.com/browser-smoke-asset.pdf" && state.state.links.some((link) => link.relation === "uses" && link.a.kind === "mk" && link.a.id === targetId && link.b.kind === "media" && link.b.id === mediaId);
  }, 20_000, 100), true, "the URL media item and its link to the target persist to the isolated server database");

  await evaluate(page, `document.querySelector('#mediaList [data-media-id="${mediaId}"] [data-media-action="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#mediaList [data-media-id="${mediaId}"] [data-media-field="title"]'))`)), true, "the media item opens for editing");
  await evaluate(page, `(() => {
    const card = document.querySelector('#mediaList [data-media-id="${mediaId}"]');
    const title = card.querySelector('[data-media-field="title"]');
    title.value = "Browser smoke press kit edited";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    const notes = card.querySelector('[data-media-field="notes"]');
    notes.value = "Edited in Chromium; still linked to the target.";
    notes.dispatchEvent(new Event("input", { bubbles: true }));
    card.querySelector('[data-media-action="done"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#mediaList [data-media-id="${mediaId}"]')?.textContent.includes("Browser smoke press kit edited")`)), true, "the Media card shows the edited title");
  assert.equal(await waitFor(async () => {
    const response = await fetch(stateUrl);
    const state = await response.json();
    const media = state.state.mediaItems.find((item) => item.id === mediaId);
    return media?.title === "Browser smoke press kit edited" && media.notes === "Edited in Chromium; still linked to the target." && state.state.links.some((link) => link.relation === "uses" && link.b.kind === "media" && link.b.id === mediaId && link.a.kind === "mk" && link.a.id === targetId);
  }, 20_000, 100), true, "media edits persist while the target link remains intact");

  await evaluate(page, `document.querySelector('[data-extra-tab="ai"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const wrapper = document.querySelector('#aiRate .ai-rate-input');
    if (!wrapper) return false;
    const from = wrapper.children[0].textContent.replace("1 ", "").replace(" =", "").trim();
    const to = wrapper.children[2].textContent.trim();
    const expected = from === "USD" && to === "RON" ? 5 : from === "RON" && to === "USD" ? 0.2 : NaN;
    return Number(wrapper.querySelector('[data-ai-rate]').value) === expected;
  })()`)), true, "the AI page loads the cached exchange rate for its selected pair");
  const cachedRate = await evaluate(page, `(() => {
    const wrapper = document.querySelector('#aiRate .ai-rate-input');
    const from = wrapper.children[0].textContent.replace(/^1\\s+|\\s+=$/g, "");
    const to = wrapper.children[2].textContent.trim();
    return { from, to, value: Number(wrapper.querySelector('[data-ai-rate]').value) };
  })()`);
  const seededRates = { "USD:RON": 5, "RON:USD": 0.2 };
  assert.equal(cachedRate.value, seededRates[`${cachedRate.from}:${cachedRate.to}`], "the displayed rate matches the isolated cache entry for its pair");

  await evaluate(page, `document.querySelector('#aiRate [data-ai-rate-refresh]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiRate [role="status"].is-warning') && document.querySelector('#aiRate [data-ai-rate]')?.value)`)), true, "manual refresh uses the cached rate and reports that networking is disabled");
  assert.equal(Number(await evaluate(page, `document.querySelector('#aiRate [data-ai-rate]').value`)), cachedRate.value, "offline refresh leaves the cached pair value usable");

  await evaluate(page, `(() => {
    const rate = document.querySelector('#aiRate [data-ai-rate]');
    rate.value = "6";
    rate.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    return state.state.aiSettings?.rate === 6 && state.state.aiSettings?.rateSource === "manual";
  }, 20_000, 100), true, "a hand-entered rate saves as manual shared AI settings");
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#aiRate [role="status"].is-warning') && document.querySelector('#aiRate .settings-hint')?.textContent.length > 0`)), true, "the manual rate replaces the offline refresh warning with its saved hint");

  const currenciesBeforeReverse = await evaluate(page, `Array.from(document.querySelectorAll('#aiRate [data-ai-currency]')).map((select) => select.value)`);
  await evaluate(page, `(() => {
    const primary = document.querySelector('#aiRate [data-ai-currency="0"]');
    primary.value = ${JSON.stringify(currenciesBeforeReverse[1])};
    primary.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#aiRate [data-ai-currency="0"]')?.value === ${JSON.stringify(currenciesBeforeReverse[1])} && document.querySelector('#aiRate [data-ai-rate]')?.value !== ""`)), true, "choosing the second currency as primary reverses the pair and reloads its cached rate");
  const reversedCurrencies = await evaluate(page, `Array.from(document.querySelectorAll('#aiRate [data-ai-currency]')).map((select) => select.value)`);
  // EUR, the third currency, stays in place; only the first two swap.
  assert.deepEqual(reversedCurrencies, [currenciesBeforeReverse[1], currenciesBeforeReverse[0], "EUR"], "the selectors show the reversed currency order");

  await evaluate(page, `(() => {
    const third = document.querySelector('#aiRate [data-ai-currency="2"]');
    third.value = "";
    third.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelectorAll('#aiRate [data-ai-rate]').length === 1`)), true, "removing the third currency leaves one exchange rate");

  await evaluate(page, `(() => {
    const secondary = document.querySelector('#aiRate [data-ai-currency="1"]');
    secondary.value = "";
    secondary.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#aiRate [data-ai-rate]') && !document.querySelector('#aiRate [data-ai-rate-refresh]')`)), true, "removing the second currency hides the exchange-rate controls");
  await evaluate(page, `(() => {
    const secondary = document.querySelector('#aiRate [data-ai-currency="1"]');
    secondary.value = ${JSON.stringify(reversedCurrencies[1])};
    secondary.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiRate [data-ai-rate]')?.value)`)), true, "restoring the second currency makes the pair controls available again");
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    const settings = state.state.aiSettings;
    return settings?.currencies?.[0] === reversedCurrencies[0] && settings?.currencies?.[1] === reversedCurrencies[1] && Number(settings.rate) > 0 && settings.rateSource === "auto";
  }, 20_000, 100), true, "the restored currency pair and its cached rate persist before adding an account");

  await evaluate(page, `document.querySelector('[data-extra-add="ai"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiGroups [data-ai-field="name"]') && document.querySelector('#aiGroups [data-ai-field="kind"]'))`)), true, "Add AI account opens the editable subscription card variant");
  const aiAccountId = await evaluate(page, `document.querySelector('#aiGroups [data-ai-field="name"]').dataset.id`);
  const primaryCurrency = await evaluate(page, `document.querySelector('#aiRate [data-ai-currency="0"]').value`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    const account = state.state.aiAccounts?.find((entry) => entry.id === aiAccountId);
    return account?.kind === "subscription" && account.name && account.cost === "";
  }, 20_000, 100), true, "the new subscription is created before its fields are edited");
  // The totals are in two currencies here, yet a subscription can still cost EUR.
  assert.deepEqual(
    await evaluate(page, `Array.from(document.querySelectorAll('#aiGroups [data-ai-id="${aiAccountId}"] [data-ai-field="costCurrency"] option')).map((option) => option.value).sort()`),
    ["EUR", "RON", "USD"],
    "a subscription's cost can always be in RON, USD or EUR",
  );
  await evaluate(page, `(() => {
    const card = document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"]');
    const name = card.querySelector('[data-ai-field="name"]');
    name.value = "Browser smoke subscription";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    const cost = card.querySelector('[data-ai-field="cost"]');
    cost.value = "10";
    cost.dispatchEvent(new Event("input", { bubbles: true }));
    const currency = card.querySelector('[data-ai-field="costCurrency"]');
    currency.value = ${JSON.stringify(primaryCurrency)};
    currency.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    const account = state.state.aiAccounts?.find((entry) => entry.id === aiAccountId);
    return account?.kind === "subscription" && account.name === "Browser smoke subscription" && account.cost === "10" && account.costCurrency === primaryCurrency;
  }, 20_000, 100), true, "editing the subscription autosaves its name, cost and currency");
  await evaluate(page, `document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"] [data-ai-action="done"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const card = document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"]');
    return card?.classList.contains("read-only-card") && card.querySelector('.ai-kind-badge')?.dataset.kind === "subscription" && card.textContent.includes("Browser smoke subscription") && Boolean(document.querySelector('#aiGroups .ai-total-row'));
  })()`)), true, "the saved subscription card contributes to the monthly totals");
  const aiTotalsBeforeExclusion = await evaluate(page, `Array.from(document.querySelectorAll('#aiGroups .ai-total-value strong')).map((node) => node.textContent)`);
  assert.equal(aiTotalsBeforeExclusion.length, 2, "monthly totals are shown in both selected currencies");
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    const account = state.state.aiAccounts?.find((entry) => entry.id === aiAccountId);
    return account?.kind === "subscription" && account.name === "Browser smoke subscription" && account.cost === "10" && account.costCurrency === primaryCurrency;
  }, 20_000, 100), true, "the subscription account saves before its totals setting is edited");

  await evaluate(page, `document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"] [data-ai-action="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"] [data-ai-field="strikethrough"]')?.checked === false)`)), true, "the saved subscription reopens with its inclusion control unchecked");
  await evaluate(page, `(() => {
    const card = document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"]');
    const exclude = card.querySelector('[data-ai-field="strikethrough"]');
    exclude.checked = true;
    exclude.dispatchEvent(new Event("change", { bubbles: true }));
    card.querySelector('[data-ai-action="done"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#aiGroups [data-ai-id="${aiAccountId}"]')?.classList.contains("is-strikethrough")`)), true, "the subscription card variant reflects exclusion from totals");
  const aiTotalsAfterExclusion = await evaluate(page, `Array.from(document.querySelectorAll('#aiGroups .ai-total-value strong')).map((node) => node.textContent)`);
  assert.notDeepEqual(aiTotalsAfterExclusion, aiTotalsBeforeExclusion, "excluding the subscription changes the displayed monthly totals");
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    const account = state.state.aiAccounts?.find((entry) => entry.id === aiAccountId);
    return account?.kind === "subscription" && account.name === "Browser smoke subscription" && account.cost === "10" && account.costCurrency === primaryCurrency && account.strikethrough === true;
  }, 20_000, 100), true, "the subscription variant and its totals exclusion persist to shared data");

  await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-action="add"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]'))`)), true, "the first AI flow item opens for editing");
  const firstFlowId = await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]').dataset.id`);
  await evaluate(page, `(() => {
    const row = document.querySelector('#aiFlowWrap [data-ai-flow-id="${firstFlowId}"]');
    const provider = row.querySelector('[data-ai-flow-field="subApi"]');
    provider.value = "Browser flow first provider";
    provider.dispatchEvent(new Event("input", { bubbles: true }));
    const model = row.querySelector('[data-ai-flow-field="model"]');
    model.value = "First test model";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    row.querySelector('[data-ai-flow-field="subApi"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  })()`);
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    return state.state.aiFlow?.some((item) => item.id === firstFlowId && item.subApi === "Browser flow first provider" && item.model === "First test model");
  }, 20_000, 100), true, "the first flow item is saved before adding another");

  await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-action="add"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]') && document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]').dataset.id !== "${firstFlowId}")`)), true, "a second AI flow item opens for editing");
  const secondFlowId = await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-field="subApi"]').dataset.id`);
  await evaluate(page, `(() => {
    const row = document.querySelector('#aiFlowWrap [data-ai-flow-id="${secondFlowId}"]');
    const provider = row.querySelector('[data-ai-flow-field="subApi"]');
    provider.value = "Browser flow second provider";
    provider.dispatchEvent(new Event("input", { bubbles: true }));
    const model = row.querySelector('[data-ai-flow-field="model"]');
    model.value = "Second test model";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    row.querySelector('[data-ai-flow-field="subApi"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-id="${secondFlowId}"]')?.textContent.includes("Browser flow second provider")`)), true, "the second flow item saves and returns to read-only mode");
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    return state.state.aiFlow?.some((item) => item.id === secondFlowId && item.subApi === "Browser flow second provider" && item.model === "Second test model");
  }, 20_000, 100), true, "both AI flow items are saved before reordering");

  const initialFlowOrder = await evaluate(page, `Array.from(document.querySelectorAll('#aiFlowWrap .ai-flow-list [data-ai-flow-id]')).map((row) => row.dataset.aiFlowId)`);
  assert.deepEqual(initialFlowOrder, [firstFlowId, "ai-flow-separator-occasional", secondFlowId], "the occasional divider separates the two saved flow items");
  await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-id="${secondFlowId}"] [data-ai-flow-action="move-up"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Array.from(document.querySelectorAll('#aiFlowWrap .ai-flow-list [data-ai-flow-id]')).map((row) => row.dataset.aiFlowId).join(",") === ${JSON.stringify([firstFlowId, secondFlowId, "ai-flow-separator-occasional"].join(","))}`)), true, "Move up places the second flow item before the divider");
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    return state.state.aiFlow?.map((item) => item.id).join(",") === [firstFlowId, secondFlowId, "ai-flow-separator-occasional"].join(",");
  }, 20_000, 100), true, "the reordered current-flow sequence persists to shared data");

  await evaluate(page, `document.querySelector('#aiFlowWrap [data-ai-flow-id="${firstFlowId}"] [data-ai-flow-action="delete"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="yes"]'))`)), true, "deleting a current-flow item asks for confirmation");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#aiFlowWrap [data-ai-flow-id="${firstFlowId}"]') && Boolean(document.querySelector('#aiFlowWrap [data-ai-flow-id="${secondFlowId}"]'))`)), true, "confirmation removes only the selected flow item");
  assert.equal(await waitFor(async () => {
    const response = await fetch(globalUrl);
    const state = await response.json();
    const flow = state.state.aiFlow || [];
    return flow.map((item) => item.id).join(",") === [secondFlowId, "ai-flow-separator-occasional"].join(",") && flow[0].subApi === "Browser flow second provider";
  }, 20_000, 100), true, "the deletion persists while the reordered flow item and divider remain");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const app = scripts.find((script) => script.url === pathToFileURL(path.join(PUBLIC, "app.js")).href);
  assert.ok(app, "the browser executed public/app.js");
  assert.ok(app.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "the main app has executed V8 ranges");

  // c8 reads the same raw V8 ScriptCoverage shape as Profiler.takePreciseCoverage.
  // Only coverage runs set NODE_V8_COVERAGE, so ordinary npm test leaves no report files.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-browser.json`), JSON.stringify({ result: scripts }));
  }
});
