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

test("Settings creates, compares and verifies a pinned backup in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Backups browser");
  const saved = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: "backup-before",
    baseRevision: 0,
    value: { id: "backup-before", name: "Saved before backup", organization: "Example startup", tags: [] },
  }]);
  assert.equal(saved.status, 200, await saved.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object"`), 15_000, 100), true, "the tracker and startup page load");
  await evaluate(page, `document.querySelector("#settingsButton").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsPanel").open`)), true, "Settings opens");
  await evaluate(page, `document.querySelector('[data-settings-section="backups"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsContent .settings-backup-create") !== null`)), true, "the Backups section loads");
  assert.equal(await evaluate(page, `document.querySelector("#settingsContent .settings-general-backup") !== null`), true, "General backup is on the page");
  assert.equal(await evaluate(page, `document.querySelector("#settingsContent .settings-general-export button.primary-button") !== null`), true, "the full backup is one zip download button");
  assert.equal(await evaluate(page, `(() => {
    const blocks = [...document.querySelectorAll("#settingsContent .settings-block")];
    const general = document.querySelector("#settingsContent .settings-general-backup");
    const create = document.querySelector("#settingsContent .settings-backup-create")?.closest(".settings-block");
    return blocks.indexOf(general) < blocks.indexOf(create);
  })()`), true, "General backup comes above the startup backups");
  assert.equal(await evaluate(page, `document.querySelector("#settingsContent .settings-general-import input[type=file]")?.accept.includes(".sqlite")`), true, "the general import accepts a database file too");
  assert.equal(await evaluate(page, `(() => {
    const general = document.querySelector("#settingsContent .settings-general-backup");
    const exportAction = general.querySelector(".settings-general-export .primary-button");
    const importAction = general.querySelector(".settings-general-import .settings-file-button");
    const left = exportAction.getBoundingClientRect();
    const right = importAction.getBoundingClientRect();
    return Math.abs(left.top - right.top) <= 1 && left.left < right.left;
  })()`), true, "export and restore sit on the same line, one left and one right");
  assert.equal(await evaluate(page, `(() => {
    const general = document.querySelector("#settingsContent .settings-general-backup");
    return general.querySelector(".settings-export-progress").hidden && general.querySelector(".settings-export-status").hidden;
  })()`), true, "progress and status take no space until export starts");

  const downloadDir = path.join(server.home, "downloads");
  fs.mkdirSync(downloadDir, { recursive: true });
  await page.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  await evaluate(page, `document.querySelector("#settingsContent .settings-general-export button.primary-button").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsContent .settings-export-status")?.textContent.includes("Backup downloaded")`), 30_000, 100), true, "the export reports when the backup is ready");
  assert.equal(await waitFor(() => fs.readdirSync(downloadDir).some((name) => name.endsWith(".zip")), 30_000, 100), true, "the general backup file reaches the download folder");
  const downloaded = fs.readdirSync(downloadDir).find((name) => name.endsWith(".zip"));
  assert.equal(fs.readFileSync(path.join(downloadDir, downloaded)).subarray(0, 2).toString("binary"), "PK", "the downloaded file is a zip");

  await evaluate(page, `(() => {
    const form = document.querySelector("#settingsContent .settings-backup-create");
    form.querySelector('input[type="text"]').value = "browser-checkpoint";
    form.requestSubmit();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsContent .settings-backup-header strong")?.textContent.includes("browser-checkpoint")`), 15_000, 100), true, "the labeled backup appears in the list");
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsContent .settings-backup-list")?.getAttribute("aria-busy") === "false"`)), true, "the backup list finishes refreshing");

  const listed = await fetch(new URL(`api/backups?startupId=${encodeURIComponent(startup.id)}`, server.url));
  assert.equal(listed.status, 200);
  const backups = (await listed.json()).backups;
  const backup = backups.find((entry) => entry.label === "browser-checkpoint");
  assert.ok(backup, "the labeled backup is stored in this test's isolated data folder");

  await evaluate(page, `document.querySelector("#settingsContent .settings-backup button").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsContent .settings-backup-header .settings-badge.is-ok")?.textContent.includes("Verified")`), 15_000, 100), true, "the UI verifies the pinned backup");

  const changed = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "items",
    id: "backup-after",
    baseRevision: 0,
    value: { id: "backup-after", name: "Added after checkpoint", organization: "Example startup", tags: [] },
  }]);
  assert.equal(changed.status, 200, await changed.text());
  await evaluate(page, `document.querySelector("#settingsContent .settings-backup button[aria-expanded]").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#settingsContent .settings-compare-records")?.textContent.includes("Added after checkpoint")`), 15_000, 100), true, "comparison shows the post-backup record that a restore would remove");
  assert.equal(await evaluate(page, `document.querySelector("#settingsContent .settings-compare-records .settings-change.is-removed") !== null`), true, "the comparison marks the post-backup record as removed by restore");

  const exportLinks = await evaluate(page, `(() => {
    const group = [...document.querySelectorAll("#settingsContent .settings-block")].find((node) => node.querySelector("h4")?.textContent === "Export");
    return [...group.querySelectorAll('a[href*="/export"]')]
      .filter((link) => ["zip", "json"].includes(new URL(link.href).searchParams.get("format")))
      .map((link) => link.href);
  })()`);
  assert.equal(exportLinks.length, 2, "the export controls offer this startup as zip and JSON");
  assert.ok(exportLinks.every((href) => new URL(href).pathname === `/api/s/${startup.id}/export`), "the remaining exports belong to this startup");
  assert.ok(exportLinks.every((href) => new URL(href).searchParams.get("includeSensitive") !== "1"), "sensitive values are excluded by default");
  await evaluate(page, `(() => {
    const group = [...document.querySelectorAll("#settingsContent .settings-block")].find((node) => node.querySelector("h4")?.textContent === "Export");
    group.querySelector('input[type="checkbox"]').click();
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `(() => {
    const group = [...document.querySelectorAll("#settingsContent .settings-block")].find((node) => node.querySelector("h4")?.textContent === "Export");
    return [...group.querySelectorAll('a[href*="/export"]')]
      .filter((link) => ["zip", "json"].includes(new URL(link.href).searchParams.get("format")))
      .every((link) => new URL(link.href).searchParams.get("includeSensitive") === "1");
  })()`)), true, "the explicit privacy checkbox updates every export link");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/api.js", "js/settings.js"]) {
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
