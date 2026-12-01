"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { createStartup, saveOperations, uploadFile } = require("./helpers/api");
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

async function savedState(serverUrl, startupId) {
  const response = await fetch(new URL(`api/s/${startupId}/state`, serverUrl));
  assert.equal(response.status, 200);
  return (await response.json()).state;
}

test("Extra > Media copies an uploaded item to another startup and keeps the source", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const sourceStartup = await createStartup(server.url, "Media copy source");
  const destinationStartup = await createStartup(server.url, "Media copy destination");
  const fileText = "Temporary media copy fixture for the browser test.\n";
  const uploadResponse = await uploadFile(server.url, sourceStartup.id, "media-copy-fixture.txt", fileText, "text/plain");
  if (uploadResponse.status !== 200) assert.fail(await uploadResponse.text());
  const upload = await uploadResponse.json();
  const mediaId = "media-copy-browser-source";
  const createdAt = new Date().toISOString();
  const seeded = await saveOperations(server.url, sourceStartup.id, [{
    type: "upsert",
    section: "mediaItems",
    id: mediaId,
    baseRevision: 0,
    value: {
      id: mediaId,
      title: "Browser copy fixture",
      type: "document",
      sourceType: "upload",
      filePath: upload.path,
      absolutePath: upload.absolutePath,
      externalPath: "",
      originalName: upload.originalName,
      storedName: upload.storedName,
      mimeType: upload.mimeType,
      size: upload.size,
      tags: ["copy-test"],
      notes: "Temporary isolated test file.",
      pinned: true,
      createdAt,
      updatedAt: createdAt,
    },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${sourceStartup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker app loads");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="media"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="media"]').getAttribute("aria-selected") === "true" && document.querySelector('#mediaList [data-media-id="${mediaId}"]') !== null`)), true, "Extra > Media lists the uploaded source item");

  await evaluate(page, `document.querySelector('#mediaList [data-media-id="${mediaId}"] [data-media-action="copy"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#mediaList [data-media-copy-to="${mediaId}"]') !== null`)), true, "the copy controls open");
  await evaluate(page, `(() => {
    const select = document.querySelector('#mediaList [data-media-copy-to="${mediaId}"]');
    select.value = ${JSON.stringify(destinationStartup.id)};
    document.querySelector('#mediaList [data-media-action="copy-confirm"][data-id="${mediaId}"]').click();
  })()`);

  let copied;
  assert.equal(await waitFor(async () => {
    const state = await savedState(server.url, destinationStartup.id);
    copied = state?.mediaItems?.find((media) => media.copiedFrom?.startupId === sourceStartup.id && media.copiedFrom?.id === mediaId);
    return Boolean(copied);
  }, 15_000, 100), true, "the destination startup receives the copied media item");

  const sourceState = await savedState(server.url, sourceStartup.id);
  const destinationState = await savedState(server.url, destinationStartup.id);
  assert.equal(sourceState.mediaItems.length, 1, "the original remains in the source startup");
  assert.equal(sourceState.mediaItems[0].id, mediaId);
  assert.equal(sourceState.mediaItems[0].storedName, upload.storedName);
  assert.equal(destinationState.mediaItems.length, 1);
  assert.notEqual(copied.id, mediaId);
  assert.equal(copied.title, "Browser copy fixture");
  assert.deepEqual(copied.tags, ["copy-test"]);
  assert.equal(copied.pinned, false, "the copy starts unpinned");
  assert.notEqual(copied.storedName, "", "the uploaded file has a destination copy");

  const [sourceFile, destinationFile] = await Promise.all([
    fetch(new URL(upload.path.slice(1), server.url)),
    fetch(new URL(copied.filePath.slice(1), server.url)),
  ]);
  assert.equal(sourceFile.status, 200);
  assert.equal(destinationFile.status, 200);
  assert.equal(await sourceFile.text(), fileText, "the source file is unchanged");
  assert.equal(await destinationFile.text(), fileText, "the destination file contains the copied contents");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const scriptUrl = (name) => pathToFileURL(path.join(PUBLIC, name)).href;
  for (const name of ["app.js", "js/api.js"]) {
    const script = scripts.find((entry) => entry.url === scriptUrl(name));
    assert.ok(script, `the browser executed public/${name}`);
    assert.ok(script.functions.some((fn) => fn.ranges.some((range) => range.count > 0)), `public/${name} has executed V8 ranges`);
  }

  // c8 reads the same raw V8 ScriptCoverage shape as Profiler.takePreciseCoverage.
  // Only coverage runs set NODE_V8_COVERAGE, so ordinary npm test leaves no report files.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-media-copy-browser.json`), JSON.stringify({ result: scripts }));
  }
});
