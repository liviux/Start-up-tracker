"use strict";

// Exercise funding-round management through the real Funding page in Chromium.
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

async function stateAt(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return (await response.json()).state;
}

test("Funding rounds can be added, edited and deleted in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Funding rounds browser fixture");
  const seeded = await saveOperations(server.url, startup.id, [
    {
      type: "upsert",
      section: "fundingRounds",
      id: "linked-round",
      baseRevision: 0,
      value: { id: "linked-round", name: "Linked round", stage: "Seed", targetAmount: 100000, currency: "EUR" },
    },
    {
      type: "upsert",
      section: "funding",
      id: "linked-funding",
      baseRevision: 0,
      value: { id: "linked-funding", name: "Example fund", organization: "Example fund", roundId: "linked-round" },
    },
  ]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the isolated tracker page boots");

  await evaluate(page, `document.querySelector('[data-app-tab="funding"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="funding"]').getAttribute("aria-selected") === "true"`)), true, "Funding opens");
  await evaluate(page, `(() => {
    const body = document.querySelector("#fundingRoundsPanelBody");
    const toggle = document.querySelector("#fundingRoundsPanelToggle");
    if (body && getComputedStyle(body).display === "none") toggle.click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `getComputedStyle(document.querySelector("#fundingRoundsPanelBody")).display !== "none"`)), true, "the funding-round form is visible");
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#fundingRoundList [data-round-id="linked-round"]'))`)), true, "the seeded round and linked funding record render");

  await evaluate(page, `(() => {
    document.querySelector("#fundingRoundNameInput").value = "UI round";
    document.querySelector("#fundingRoundStageInput").value = "Pre-seed";
    document.querySelector("#fundingRoundTargetInput").value = "150000";
    document.querySelector("#fundingRoundCurrencyInput").value = "gbp";
    document.querySelector("#fundingRoundMinimumInput").value = "50000";
    document.querySelector("#fundingRoundCloseInput").value = "2027-04-10";
    document.querySelector("#fundingRoundForm").requestSubmit();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Array.from(document.querySelectorAll("#fundingRoundList [data-round-field=name]")).some((input) => input.value === "UI round")`)), true, "submitting the form creates a round card");
  const roundId = await evaluate(page, `Array.from(document.querySelectorAll("#fundingRoundList [data-round-field=name]")).find((input) => input.value === "UI round").dataset.id`);
  assert.ok(roundId, "the new round has an id");
  assert.equal(await evaluate(page, `document.querySelector("#fundingRoundCurrencyInput").value`), "EUR", "adding a round resets the form currency to EUR");

  await evaluate(page, `(() => {
    const values = {
      name: "  UI round edited  ",
      stage: " Seed ",
      targetAmount: "125000",
      currency: " usd ",
      minimumClose: "40000",
      expectedCloseDate: "2027-06-15",
    };
    for (const [key, value] of Object.entries(values)) {
      const input = document.querySelector('#fundingRoundList [data-round-id="${roundId}"] [data-round-field="' + key + '"]');
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    document.querySelector('#fundingRoundList [data-round-id="${roundId}"] [data-round-field="expectedCloseDate"]').dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(async () => {
    const state = await stateAt(server.url, startup.id);
    const round = state.fundingRounds.find((entry) => entry.id === roundId);
    return round?.name === "UI round edited" && round.stage === "Seed" && round.targetAmount === 125000 && round.currency === "USD" && round.minimumClose === 40000 && round.expectedCloseDate === "2027-06-15";
  }, 10_000, 100), true, "inline edits trim text, normalize amounts and currency, and persist the expected close date");

  await evaluate(page, `document.querySelector('#fundingRoundList [data-round-id="${roundId}"] [data-round-action="delete"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="no"]'))`)), true, "deleting a round asks for confirmation");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="no"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector(".app-dialog") && Boolean(document.querySelector('#fundingRoundList [data-round-id="${roundId}"]'))`)), true, "cancel leaves the round in the list");

  await evaluate(page, `document.querySelector('#fundingRoundList [data-round-id="${roundId}"] [data-round-action="delete"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="yes"]'))`)), true, "the delete confirmation can be reopened");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(async () => {
    const state = await stateAt(server.url, startup.id);
    return !state.fundingRounds.some((entry) => entry.id === roundId);
  }, 10_000, 100), true, "confirming removes the edited round from the startup");

  await evaluate(page, `document.querySelector('#fundingRoundList [data-round-id="linked-round"] [data-round-action="delete"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('.app-dialog [data-dialog-answer="yes"]'))`)), true, "the linked round also requires confirmation");
  await evaluate(page, `document.querySelector('.app-dialog [data-dialog-answer="yes"]').click()`);
  assert.equal(await waitFor(async () => {
    const state = await stateAt(server.url, startup.id);
    return !state.fundingRounds.some((entry) => entry.id === "linked-round") && state.funding.find((entry) => entry.id === "linked-funding")?.roundId === "";
  }, 10_000, 100), true, "deleting a linked round clears the funding record relationship");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appScript = scripts.find((script) => script.url === pathToFileURL(path.join(PUBLIC, "app.js")).href);
  assert.ok(appScript, "Chromium executed public/app.js");
  assert.ok(appScript.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "the funding-round workflow contributed browser execution ranges");
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-funding-rounds.json`), JSON.stringify({ result: scripts }));
  }
});
