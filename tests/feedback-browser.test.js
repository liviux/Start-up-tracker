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

test("the feedback page creates, edits and saves evidence in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Feedback browser");
  const targetId = "feedback-browser-ready-target";
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: targetId,
    baseRevision: 0,
    value: { id: targetId, name: "Feedback readiness target", organization: "Example startup", status: "new" },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app load");
  await evaluate(page, `document.querySelector('[data-app-tab="pipeline"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#taskRows [data-sp-row="${targetId}"]'))`)), true, "the seeded target appears in Marketing after startup state loads");

  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="feedback"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="feedback"]').getAttribute("aria-selected") === "true" && document.querySelector("#extraSubpageFeedback").style.display !== "none"`)), true, "Feedback opens from Extra");

  await evaluate(page, `document.querySelector('[data-extra-add="feedback"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.manager-layout[data-extra-form="feedback"]').classList.contains("is-form-open")`)), true, "the feedback form opens");
  await evaluate(page, `(() => {
    const form = document.querySelector("#feedbackForm");
    form.querySelector("#feedbackTypeInput").value = "bug-report";
    form.querySelector("#feedbackStatusInput").value = "reviewing";
    form.querySelector("#feedbackSourceInput").value = "support-ticket";
    form.querySelector("#feedbackAudienceInput").value = "Early access users";
    form.querySelector("#feedbackTitleInput").value = "Setup link expires too soon";
    form.querySelector("#feedbackDescriptionInput").value = "A user could not finish setup because the invitation link had expired.";
    form.querySelector("#feedbackOutcomeInput").value = "Setup was blocked.";
    form.querySelector("#feedbackActionInput").value = "Review invitation expiry settings.";
    form.querySelector('[type="submit"]').click();
  })()`);

  const title = "Setup link expires too soon";
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#feedbackList .feedback-card strong')?.textContent === ${JSON.stringify(title)}`)), true, "the new feedback appears in the list");
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('.manager-layout[data-extra-form="feedback"]').classList.contains("is-form-open")`)), true, "saving closes the add form");
  assert.equal(await evaluate(page, `(() => {
    const select = name => document.querySelector('[data-extra-tab="' + name + '"]').click();
    select("feedback");
    const row = document.querySelector("#feedbackList .feedback-card");
    select("research");
    select("feedback");
    return row && row === document.querySelector("#feedbackList .feedback-card");
  })()`), true, "returning to unchanged feedback keeps the rendered row");
  const feedbackId = await evaluate(page, `document.querySelector('#feedbackList [data-feedback-id]')?.dataset.feedbackId`);
  assert.ok(feedbackId, "the created feedback has an id");

  const stateUrl = new URL(`api/s/${startup.id}/state`, server.url);
  const readSavedFeedback = async () => {
    const response = await fetch(stateUrl);
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    const items = Array.isArray(body?.state?.feedbackItems) ? body.state.feedbackItems : [];
    return items.find((entry) => entry.id === feedbackId) || null;
  };
  assert.equal(await waitFor(async () => {
    const item = await readSavedFeedback();
    return item?.title === title;
  }, 10_000, 100), true, "feedback creation persists before its first edit");
  const createdItem = await readSavedFeedback();
  assert.deepEqual({ type: createdItem?.type, source: createdItem?.source, audience: createdItem?.audience, status: createdItem?.status }, {
    type: "bug-report",
    source: "support-ticket",
    audience: "Early access users",
    status: "reviewing",
  }, "feedback creation keeps the submitted classification before its first edit");
  assert.deepEqual(await evaluate(page, `[
    document.querySelector("#feedbackTotalCount")?.textContent,
    document.querySelector("#feedbackNeedsReviewCount")?.textContent,
    document.querySelector("#feedbackBlockerCount")?.textContent,
  ]`), ["1", "1", "1"], "the feedback summary counts the new review and blocker in one pass");

  await evaluate(page, `document.querySelector('#feedbackList [data-feedback-action="edit"][data-id="${feedbackId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#feedbackList [data-feedback-id="${feedbackId}"] [data-feedback-field="description"]')?.value.includes("invitation link had expired")`)), true, "the evidence editor opens with the saved description");
  const editedTitle = "Invitation expiry blocks setup";
  await evaluate(page, `(() => {
    const card = document.querySelector('#feedbackList [data-feedback-id="${feedbackId}"]');
    const titleInput = card.querySelector('[data-feedback-field="title"]');
    titleInput.value = ${JSON.stringify(editedTitle)};
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    const status = card.querySelector('[data-feedback-field="status"]');
    status.value = "acted";
    status.dispatchEvent(new Event("change", { bubbles: true }));
    const action = card.querySelector('[data-feedback-field="action"]');
    action.value = "Shorten invitation lifetime and notify users.";
    action.dispatchEvent(new Event("input", { bubbles: true }));
    card.querySelector('[data-feedback-action="done"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const card = document.querySelector('#feedbackList [data-feedback-id="${feedbackId}"]');
    return card?.querySelector(".manager-card-header strong")?.textContent === ${JSON.stringify(editedTitle)} && card?.querySelector(".status-badge")?.dataset.status === "acted" && card?.textContent.includes("Shorten invitation lifetime and notify users.");
  })()`)), true, "the edited title, status and next action render in the list");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#feedbackNeedsReviewCount")?.textContent === "0"`)), true, "changing the status updates the review summary");

  assert.equal(await waitFor(async () => {
    const item = await readSavedFeedback();
    return item?.type === "bug-report" && item.source === "support-ticket" && item.audience === "Early access users" && item.title === editedTitle && item.status === "acted" && item.action === "Shorten invitation lifetime and notify users.";
  }, 10_000, 100), true, "feedback creation and edits persist in the isolated startup database");

  await evaluate(page, `(() => {
    const search = document.querySelector("#feedbackSearchInput");
    search.value = "not-a-match";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector('#feedbackList [data-feedback-id="${feedbackId}"]')`)), true, "search hides feedback that does not match");
  await evaluate(page, `(() => {
    const search = document.querySelector("#feedbackSearchInput");
    search.value = "invitation";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#feedbackList [data-feedback-id="${feedbackId}"]'))`)), true, "search shows a matching feedback record");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  const appScript = scripts.find((entry) => entry.url === appUrl);
  assert.ok(appScript, "the browser executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "public/app.js has executed V8 ranges");

  // c8 consumes the raw V8 ScriptCoverage shape; only coverage runs write it.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-feedback-browser.json`), JSON.stringify({ result: scripts }));
  }
});
