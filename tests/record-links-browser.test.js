"use strict";

// A real browser exercises record links through the Links tab and picker.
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

test("Marketing, Programs and Funding records link across sections in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Record links browser demo");
  const records = [
    { section: "items", id: "link-mk", value: { id: "link-mk", name: "Demo marketing target", organization: "Example startup" } },
    { section: "programs", id: "link-po", value: { id: "link-po", name: "Demo accelerator", organization: "Example program", status: "planned" } },
    { section: "funding", id: "link-fu", value: { id: "link-fu", name: "Demo seed round", organization: "Example fund" } },
  ];
  const seeded = await saveOperations(server.url, startup.id, records.map(({ section, id, value }) => ({ type: "upsert", section, id, baseRevision: 0, value })));
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });
  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app load");

  async function openRecord(tab, view, id, title) {
    await evaluate(page, `document.querySelector('[data-app-tab="${tab}"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-app-tab="${tab}"]').getAttribute("aria-selected") === "true"`)), true, `${tab} opens`);
    assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('${view} [data-sp-open="${id}"]'))`)), true, `${title} appears in its list`);
    await evaluate(page, `document.querySelector('${view} [data-sp-open="${id}"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(title)}`)), true, `${title} opens`);
  }

  async function showLinks() {
    await evaluate(page, `document.querySelector('#recordWindow [data-rw-tab="links"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-links [data-link-relation]'))`)), true, "the record Links tab and picker render");
  }

  async function addRelated(kind, id, title) {
    await evaluate(page, `(() => {
      const input = document.querySelector('#recordWindowPane-links .item-picker-input');
      input.value = ${JSON.stringify(title)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    assert.equal(await waitFor(() => evaluate(page, `Boolean(document.querySelector('#recordWindowPane-links [role="option"][data-key="${kind}:${id}"]'))`)), true, `${title} is available in the linked-record picker`);
    await evaluate(page, `document.querySelector('#recordWindowPane-links [role="option"][data-key="${kind}:${id}"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `Array.from(document.querySelectorAll('#recordWindowPane-links .links-row .links-open')).some((button) => button.textContent === ${JSON.stringify(title)})`)), true, `${title} appears in the Links panel`);
  }

  async function openLinked(kind, id, title) {
    await evaluate(page, `document.querySelector('#recordWindowPane-links [data-link-open="${kind}:${id}"]').click()`);
    assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#recordWindow").classList.contains("open") && document.querySelector("#recordWindowTitle").textContent === ${JSON.stringify(title)} && document.querySelector("#recordWindow [data-rw-section]").dataset.section === "${kind}"`)), true, `the linked ${kind} record opens from its link`);
  }

  await openRecord("pipeline", "#pipelineView", "link-mk", "Demo marketing target");
  await showLinks();
  await addRelated("po", "link-po", "Demo accelerator");
  await openLinked("po", "link-po", "Demo accelerator");
  await showLinks();
  assert.equal(await evaluate(page, `document.querySelector('#recordWindowPane-links .links-row[data-section="mk"] .links-open')?.textContent`), "Demo marketing target", "the program shows the same link back to Marketing");

  await addRelated("fu", "link-fu", "Demo seed round");
  await openLinked("fu", "link-fu", "Demo seed round");
  await showLinks();
  assert.equal(await evaluate(page, `document.querySelector('#recordWindowPane-links .links-row[data-section="po"] .links-open')?.textContent`), "Demo accelerator", "Funding shows the same link back to Programs");

  await addRelated("mk", "link-mk", "Demo marketing target");
  assert.deepEqual(await evaluate(page, `Array.from(document.querySelectorAll('#recordWindowPane-links .links-row')).map((row) => ({ section: row.dataset.section, title: row.querySelector('.links-open').textContent })).sort((a, b) => a.section.localeCompare(b.section))`), [
    { section: "mk", title: "Demo marketing target" },
    { section: "po", title: "Demo accelerator" },
  ], "Funding visibly links to both other sections");

  assert.equal(await waitFor(async () => {
    const state = await stateAt(server.url, startup.id);
    return state.links?.length === 3;
  }, 10_000, 100), true, "the three links persist to the isolated startup");
  const linkedState = await stateAt(server.url, startup.id);
  const pairs = linkedState.links.map((link) => [
    `${link.a.kind}:${link.a.id}`,
    `${link.b.kind}:${link.b.id}`,
  ].sort().join("|"));
  assert.deepEqual(pairs.sort(), [
    "fu:link-fu|mk:link-mk",
    "fu:link-fu|po:link-po",
    "mk:link-mk|po:link-po",
  ]);
  assert.ok(linkedState.links.every((link) => link.relation === "related"));

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/record-window.js", "js/components/item-picker.js", "js/links-model.js"]) {
    const script = scripts.find((entry) => entry.url === scriptUrl(name));
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-browser.json`), JSON.stringify({ result: scripts }));
  }
});
