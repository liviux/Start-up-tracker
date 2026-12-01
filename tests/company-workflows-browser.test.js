"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { makeTempHome, startServer } = require("./helpers/server");
const { seedStartup } = require("./helpers/api");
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

function dateAfter(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

async function savedState(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return (await response.json()).state;
}

test("Company setup and event deadlines save through the real Chromium page", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const home = makeTempHome("startup-tracker-company-browser-");
  const startupId = seedStartup(path.join(home, "data", "tracker.sqlite"), "Company browser", {
    companyProfile: {
      templateId: "uk-ltd",
      legalForm: "Private limited company",
      countryName: "United Kingdom",
      incorporated: true,
      incorporationDate: "2025-01-15",
      fiscalYearEnd: "03-31",
      conditions: [],
      fields: {},
      people: [],
    },
    companySteps: [],
    companyObligations: [],
    companyDeadlines: [],
  });
  const server = await startServer({ home });
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startupId}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object"`), 15_000, 100), true, "the startup page boots");
  await evaluate(page, `document.querySelector('[data-app-tab="company"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#companyPage [data-company-tab="setup"]') !== null`), 15_000, 100), true, "the Company page loads its template");

  await evaluate(page, `document.querySelector('#companyPage [data-company-tab="setup"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#companyPage [data-company-add="step"]') !== null`)), true, "the template setup steps are visible");
  await evaluate(page, `document.querySelector('#companyPage [data-company-add="step"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.company-window.open [data-cw-form]') !== null`)), true, "the new-step window opens");
  await evaluate(page, `(() => {
    const form = document.querySelector('.company-window.open [data-cw-form]');
    form.querySelector('[name="title"]').value = "Prepare a test company binder";
    form.querySelector('[name="dueDate"]').value = ${JSON.stringify(dateAfter(14))};
    form.querySelector('[name="status"]').value = "preparing";
    form.querySelector('[name="notes"]').value = "Browser test only";
    document.querySelector('.company-window.open [data-cw-save]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `Array.from(document.querySelectorAll('#companyPage .company-step h4')).some((heading) => heading.textContent === "Prepare a test company binder")`), 10_000, 100), true, "the custom setup step appears in the list");
  assert.equal(await waitFor(async () => {
    const state = await savedState(server.url, startupId);
    return state.companySteps?.some((step) => step.title === "Prepare a test company binder" && step.status === "preparing" && step.notes === "Browser test only");
  }, 15_000, 100), true, "the setup step persists to the isolated database");

  await evaluate(page, `document.querySelector('#companyPage [data-company-tab="obligations"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#companyPage [data-company-add="deadline:report-changes"]') !== null`)), true, "an event-based template obligation offers an add-date action");
  await evaluate(page, `document.querySelector('#companyPage [data-company-add="deadline:report-changes"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.company-window.open [name="dueDate"]') !== null`)), true, "the event date window opens");
  const eventDate = dateAfter(7);
  const deadlineId = `report-changes@${eventDate}`;
  await evaluate(page, `(() => {
    const form = document.querySelector('.company-window.open [data-cw-form]');
    form.querySelector('[name="dueDate"]').value = ${JSON.stringify(eventDate)};
    form.querySelector('[name="status"]').value = "preparing";
    form.querySelector('[name="notes"]').value = "Date added in browser test";
    document.querySelector('.company-window.open [data-cw-save]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#companyPage [data-deadline-id="${deadlineId}"]') !== null`), 10_000, 100), true, "the new date appears in the deadlines table");
  assert.equal(await waitFor(async () => {
    const state = await savedState(server.url, startupId);
    return state.companyDeadlines?.some((deadline) => deadline.id === deadlineId && deadline.manual && deadline.status === "preparing");
  }, 15_000, 100), true, "the manual deadline persists in the isolated database");

  await evaluate(page, `document.querySelector('#companyPage [data-company-open="deadline:${deadlineId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('.company-window.open [name="status"]') !== null`)), true, "the saved deadline can be edited");
  await evaluate(page, `(() => {
    const form = document.querySelector('.company-window.open [data-cw-form]');
    form.querySelector('[name="status"]').value = "completed";
    form.querySelector('[name="notes"]').value = "Filed in the browser test";
    document.querySelector('.company-window.open [data-cw-save]').click();
  })()`);
  assert.equal(await waitFor(async () => {
    const state = await savedState(server.url, startupId);
    return state.companyDeadlines?.some((deadline) => deadline.id === deadlineId && deadline.status === "completed" && deadline.notes === "Filed in the browser test");
  }, 15_000, 100), true, "editing the deadline records its completed status and note");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/api.js", "js/company-model.js", "js/company-page.js", "js/company-recurrence.js"]) {
    const script = scripts.find((entry) => entry.url === scriptUrl(name));
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }

  // c8 reads the same raw V8 ScriptCoverage shape as Profiler.takePreciseCoverage.
  // Only coverage runs set NODE_V8_COVERAGE, so ordinary npm test leaves no report files.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-browser.json`), JSON.stringify({ result: scripts }));
  }
});
