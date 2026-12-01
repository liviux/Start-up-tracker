"use strict";

// Exercise the Programs and Funding date queues through the real calendar UI.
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
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const date = Object.fromEntries(parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]));
  return `${date.year}-${date.month}-${date.day}`;
}

function shiftDate(date, days) {
  const value = new Date(`${date}T12:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

test("the calendar shows Programs and Funding dates in On this day and Due by modes", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Calendar due-by browser");
  const settings = await (await fetch(new URL("api/settings", server.url))).json();
  const targetDate = shiftDate(dateInTimeZone(settings.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone), 2);
  const laterDate = shiftDate(targetDate, 1);
  const records = [
    {
      section: "programs", id: "calendar-po-action",
      value: {
        id: "calendar-po-action", name: "Example program action", organization: "Example program", status: "planned",
        nextAction: "Send application", nextActionDate: targetDate,
        details: { submittedOn: laterDate, interviewOn: shiftDate(laterDate, 1) },
        timeline: [{ id: "calendar-po-key-date", type: "key-date", title: "Example review date", date: shiftDate(laterDate, 2) }],
      },
    },
    {
      section: "programs", id: "calendar-po-fallback",
      value: {
        id: "calendar-po-fallback", name: "Example program interview", organization: "Example program", status: "planned",
        details: { submittedOn: laterDate, interviewOn: `${targetDate}T10:00` },
        timeline: [{ id: "calendar-po-fallback-key", type: "key-date", title: "Example milestone", date: shiftDate(laterDate, 1) }],
      },
    },
    {
      section: "funding", id: "calendar-fu-action",
      value: {
        id: "calendar-fu-action", name: "Example funding action", organization: "Example fund", status: "negotiating",
        nextAction: "Confirm terms", nextActionDate: targetDate,
        payments: [{ id: "calendar-fu-action-payment", amount: 500, currency: "EUR", status: "expected", dueDate: laterDate }],
      },
    },
    {
      section: "funding", id: "calendar-fu-payment",
      value: {
        id: "calendar-fu-payment", name: "Example expected payment", organization: "Example fund", status: "negotiating",
        payments: [
          { id: "calendar-fu-received", amount: 100, currency: "EUR", status: "received", dueDate: shiftDate(targetDate, -1) },
          { id: "calendar-fu-expected", amount: 250, currency: "EUR", status: "expected", dueDate: targetDate },
          { id: "calendar-fu-scheduled", amount: 300, currency: "EUR", status: "scheduled", dueDate: laterDate },
          { id: "calendar-fu-cancelled", amount: 400, currency: "EUR", status: "cancelled", dueDate: shiftDate(targetDate, -2) },
        ],
      },
    },
  ];
  const seeded = await saveOperations(server.url, startup.id, records.map(({ section, id, value }) => ({ type: "upsert", section, id, baseRevision: 0, value })));
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="calendar"]').click()`);
  const targetDaySelector = `#calendarDaysStrip [data-date="${targetDate}"]`;
  assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector(${JSON.stringify(targetDaySelector)}))`)), true, "the target date is in the calendar strip");
  await evaluate(page, `document.querySelector('#calendarDaysStrip [data-date="${targetDate}"]').click()`);

  for (const [section, id, title, detail] of [
    ["Programs", "calendar-po-action", "Example program action", "Send application"],
    ["Programs", "calendar-po-fallback", "Example program interview", "Interview"],
    ["Funding", "calendar-fu-action", "Example funding action", "Confirm terms"],
    ["Funding", "calendar-fu-payment", "Example expected payment", "Payment EUR 250"],
  ]) {
    const list = section === "Programs" ? "calListPrograms" : "calListFunding";
    assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#${list} .calendar-item-card[data-id="${id}"] .calendar-item-title'))`)), true, `${title} appears in On this day`);
    assert.equal(await evaluate(page, `document.querySelector('#${list} .calendar-item-card[data-id="${id}"] .calendar-item-detail')?.textContent`), detail, `${title} shows its calendar detail`);
  }

  await evaluate(page, `document.querySelector('[data-calendar-mode="by"]').click()`);
  for (const [section, id, title, detail] of [
    ["Programs", "calendar-po-action", "Example program action", "Send application"],
    ["Programs", "calendar-po-fallback", "Example program interview", "Interview"],
    ["Funding", "calendar-fu-action", "Example funding action", "Confirm terms"],
    ["Funding", "calendar-fu-payment", "Example expected payment", "Collect expected payment"],
  ]) {
    const list = section === "Programs" ? "calListPrograms" : "calListFunding";
    const selector = `#${list} .calendar-item-card[data-id="${id}"]`;
    assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector(${JSON.stringify(selector)}))`)), true, `${title} appears in Due by`);
    assert.equal(await evaluate(page, `document.querySelector(${JSON.stringify(`${selector} .calendar-item-detail`)})?.textContent`), detail, `${title} uses the expected due-by action`);
  }

  await evaluate(page, `document.querySelector('#calListPrograms .calendar-item-card[data-id="calendar-po-fallback"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector('#recordWindow [data-rw-section]').dataset.section === "po"`)), true, "a program due-by item opens its record");
  await evaluate(page, `document.querySelector("#recordWindow [data-rw-close]").click()`);
  await waitFor(() => evaluate(page, `!document.querySelector("#recordWindow").classList.contains("open")`));
  await evaluate(page, `document.querySelector('#calListFunding .calendar-item-card[data-id="calendar-fu-payment"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector('#recordWindow [data-rw-section]').dataset.section === "fu"`)), true, "a funding due-by item opens its record");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  for (const name of ["app.js", "js/calendar-model.js"]) {
    const scriptUrl = pathToFileURL(path.join(PUBLIC, name)).href;
    const script = scripts.find((entry) => entry.url === scriptUrl);
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-po-fu-calendar-browser.json`), JSON.stringify({ result: scripts }));
  }
});
