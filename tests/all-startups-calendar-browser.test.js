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

test("Calendar All startups combines dated targets and opens one in its own startup", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const source = await createStartup(server.url, "Calendar source startup");
  const destination = await createStartup(server.url, "Calendar destination startup");
  const settings = await (await fetch(new URL("api/settings", server.url))).json();
  const targetDate = dateInTimeZone(settings.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const sourceTarget = { id: "calendar-source-target", name: "Source calendar target" };
  const destinationTarget = { id: "calendar-destination-target", name: "Destination calendar target" };

  for (const [startupId, target, organization] of [
    [source.id, sourceTarget, "Source company"],
    [destination.id, destinationTarget, "Destination company"],
  ]) {
    const saved = await saveOperations(server.url, startupId, [{
      type: "upsert",
      section: "items",
      id: target.id,
      baseRevision: 0,
      value: {
        id: target.id,
        name: target.name,
        organization,
        status: "new",
        nextAction: "Follow up",
        nextActionDate: targetDate,
        tags: [],
      },
    }]);
    assert.equal(saved.status, 200, await saved.text());
  }

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${source.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the source startup page loads");
  await evaluate(page, `document.querySelector('[data-app-tab="calendar"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#calListMarketing .calendar-item-card[data-id="${sourceTarget.id}"]') !== null`)), true, "the source target appears in its own Calendar");
  assert.equal(await evaluate(page, `document.querySelector('#calListMarketing .calendar-item-card[data-id="${destinationTarget.id}"]') === null`), true, "This startup scope excludes the destination target");

  await evaluate(page, `document.querySelector('[data-calendar-scope="all"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-calendar-scope="all"]').getAttribute("aria-pressed") === "true"
    && document.querySelector('#calListMarketing .calendar-item-card[data-id="${sourceTarget.id}"]') !== null
    && document.querySelector('#calListMarketing .calendar-item-card[data-id="${destinationTarget.id}"]') !== null`), 15_000, 100), true, "All startups adds the dated target from the other startup");

  const sourceCard = `#calListMarketing .calendar-item-card[data-id="${sourceTarget.id}"]`;
  const destinationCard = `#calListMarketing .calendar-item-card[data-id="${destinationTarget.id}"]`;
  assert.equal(await evaluate(page, `document.querySelector('${sourceCard}').dataset.startupId`), source.id);
  assert.equal(await evaluate(page, `document.querySelector('${sourceCard} .startup-chip-name').textContent`), source.name);
  assert.equal(await evaluate(page, `document.querySelector('${destinationCard}').dataset.startupId`), destination.id);
  assert.equal(await evaluate(page, `document.querySelector('${destinationCard} .startup-chip-name').textContent`), destination.name);
  assert.equal(await evaluate(page, `document.querySelectorAll('#calListMarketing .calendar-item-card').length`), 2, "the source event is not duplicated in the combined view");

  const origin = new URL(server.url).origin;
  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  const appScript = scripts.find((script) => script.url === appUrl);
  assert.ok(appScript?.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), "public/app.js executed the all-startups calendar");
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-all-startups-calendar-browser.json`), JSON.stringify({ result: scripts }));
  }

  await evaluate(page, `document.querySelector('${destinationCard}').click()`);
  assert.equal(await waitFor(() => evaluate(page, `location.pathname === ${JSON.stringify(`/s/${destination.id}/`)}
    && window.StartupTrackerStartups?.current?.()?.id === ${JSON.stringify(destination.id)}`), 15_000, 100), true, "opening the combined event switches to its owner startup");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open")
    && document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(destinationTarget.name)}`)), true, "the destination target opens in its record window");
  assert.equal(await evaluate(page, `document.querySelector("#breadcrumbStartup").textContent`), destination.name, "the page identity matches the event owner");
});
