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

function dateInTimeZone(timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const date = Object.fromEntries(parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]));
  return `${date.year}-${date.month}-${date.day}`;
}

test("the calendar navigates to a dated target and opens its record in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Calendar browser");
  const settings = await (await fetch(new URL("api/settings", server.url))).json();
  const timeZone = settings.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const targetDate = dateInTimeZone(timeZone);
  const targetId = "calendar-browser-target";
  const targetName = "Calendar browser target";
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: targetId,
    baseRevision: 0,
    value: {
      id: targetId,
      name: targetName,
      organization: "Example startup",
      status: "new",
      nextAction: "Send a follow-up",
      nextActionDate: targetDate,
      tags: [],
    },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="calendar"]').click()`);
  await evaluate(page, `document.querySelector("#calendarMonthToggle").click()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#calendarMonthPanel").hidden`)), true, "the month calendar opens");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#calendarMonthGrid [data-date="${targetDate}"] .day-count[data-section="mk"]')?.textContent === "1"`)), true, "the target date is marked in the month grid");
  await evaluate(page, `document.querySelector('#calendarMonthGrid [data-date="${targetDate}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#calendarMonthPanel").hidden && document.querySelector("#calendarDaysStrip .selected")?.dataset.date === "${targetDate}"`)), true, "selecting a month date updates the calendar day");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#calListMarketing .calendar-item-card[data-id="${targetId}"] .calendar-item-title')?.textContent === ${JSON.stringify(targetName)}`)), true, "the dated target appears under Marketing for that day");
  await evaluate(page, `document.querySelector('#calListMarketing .calendar-item-card[data-id="${targetId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(targetName)}`)), true, "the calendar event opens the target record");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  for (const name of ["app.js", "js/calendar-model.js"]) {
    const scriptUrl = pathToFileURL(path.join(PUBLIC, name)).href;
    const script = scripts.find((entry) => entry.url === scriptUrl);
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
