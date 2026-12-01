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

function hasExecutedCode(script) {
  return script?.functions.some((fn) => fn.ranges.some((range) => range.count > 0));
}

test("Extra research links create, filter, edit and move into shared data in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Daily links browser");
  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="research"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="research"]').getAttribute("aria-selected") === "true" && document.querySelector("#extraSubpageResearch").style.display !== "none"`)), true, "Research links opens from Extra");

  await evaluate(page, `document.querySelector('[data-extra-add="research"]').click()`);
  await evaluate(page, `(() => {
    document.querySelector("#dailySubcategoryInput").value = "github";
    document.querySelector("#dailyTitleInput").value = "Browser research sources";
    document.querySelector("#dailyUrlInput").value = "https://example.com/research; https://example.com/community";
    document.querySelector("#dailyPriorityInput").value = "High";
    document.querySelector("#dailyActiveInput").checked = true;
    document.querySelector("#dailySharedInput").checked = false;
    document.querySelector("#dailyDescriptionInput").value = "Two fictional sources for the integration test.";
    document.querySelector('#dailyForm [type="submit"]').click();
  })()`);
  const createdTitle = "Browser research sources";
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#dailyGroups .daily-link-card .daily-title-row strong')?.textContent === ${JSON.stringify(createdTitle)}`)), true, "the new research link appears in its group");
  const linkId = await evaluate(page, `document.querySelector('#dailyGroups [data-daily-id]')?.dataset.dailyId`);
  assert.ok(linkId, "the research link has an id");
  assert.match(await evaluate(page, `document.querySelector('#dailyGroups [data-daily-id="${linkId}"] [data-daily-action="open"]')?.getAttribute("aria-label") || ""`), /2/, "the card reports its two links");
  assert.equal(await evaluate(page, `document.querySelector('#dailyGroups .manager-group-header h3')?.textContent.includes("GitHub")`), true, "the card is grouped by its selected source");

  await evaluate(page, `(() => {
    const search = document.querySelector("#dailySearchInput");
    search.value = "fictional sources";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#dailyGroups [data-daily-id="${linkId}"]'))`)), true, "search finds a link by its description");
  await evaluate(page, `(() => {
    const search = document.querySelector("#dailySearchInput");
    search.value = "no matching link";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#dailyGroups .empty-state')?.textContent.length > 0`)), true, "search shows the no-match state");
  await evaluate(page, `(() => {
    const search = document.querySelector("#dailySearchInput");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#dailyGroups [data-daily-id="${linkId}"]'))`)), true, "clearing search restores the link");

  await evaluate(page, `document.querySelector('#dailyGroups [data-daily-action="edit"][data-id="${linkId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#dailyGroups [data-daily-id="${linkId}"] [data-daily-field="title"]'))`)), true, "the link editor opens");
  const editedTitle = "Browser research sources reviewed";
  await evaluate(page, `(() => {
    const card = document.querySelector('#dailyGroups [data-daily-id="${linkId}"]');
    const fill = (selector, value, eventName = "input") => {
      const field = card.querySelector(selector);
      field.value = value;
      field.dispatchEvent(new Event(eventName, { bubbles: true }));
    };
    fill('[data-daily-field="title"]', ${JSON.stringify(editedTitle)});
    fill('[data-daily-field="subcategory"]', "newsletters", "change");
    fill('[data-daily-field="url"]', "https://example.com/research-update");
    fill('[data-daily-field="priority"]', "Low", "change");
    const active = card.querySelector('[data-daily-field="active"]');
    active.checked = false;
    active.dispatchEvent(new Event("change", { bubbles: true }));
    const shared = card.querySelector('[data-daily-field="shared"]');
    shared.checked = true;
    shared.dispatchEvent(new Event("change", { bubbles: true }));
    fill('[data-daily-field="description"]', "Reviewed and shared with other startup workspaces.");
    card.querySelector('[data-daily-action="done"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const card = document.querySelector('#dailyGroups [data-daily-id="${linkId}"]');
    const group = card?.closest(".manager-group");
    return card?.classList.contains("read-only-card") && card?.querySelector(".daily-title-row strong")?.textContent === ${JSON.stringify(editedTitle)} && card?.querySelector(".priority-badge")?.dataset.priority === "low" && card?.querySelector(".inactive-dot") && card?.querySelector(".shared-badge") && group?.querySelector("h3")?.textContent.includes("Newsletters");
  })()`)), true, "editing moves the link to Newsletters and shows its inactive/shared state");

  const localStateUrl = new URL(`api/s/${startup.id}/state`, server.url);
  const sharedStateUrl = new URL("api/global", server.url);
  assert.equal(await waitFor(async () => {
    const [localResponse, sharedResponse] = await Promise.all([fetch(localStateUrl), fetch(sharedStateUrl)]);
    const [localBody, sharedBody] = await Promise.all([localResponse.json(), sharedResponse.json()]);
    const localLinks = Array.isArray(localBody.state?.dailyLinks) ? localBody.state.dailyLinks : [];
    const sharedLinks = Array.isArray(sharedBody.state?.dailyLinks) ? sharedBody.state.dailyLinks : [];
    return !localLinks.some((link) => link.id === linkId) && sharedLinks.some((link) => link.id === linkId && link.shared && link.title === editedTitle && link.subcategory === "newsletters" && link.active === false && link.url === "https://example.com/research-update");
  }, 10_000, 100), true, "the shared link leaves startup state and saves to the isolated global store");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  assert.ok(hasExecutedCode(scripts.find((entry) => entry.url === appUrl)), "public/app.js executed the research-link workflow");

  // c8 reads raw V8 ScriptCoverage; only coverage runs write browser data.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-daily-links-browser.json`), JSON.stringify({ result: scripts }));
  }
});
