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

function hasExecutedCode(script) {
  return script?.functions.some((fn) => fn.ranges.some((range) => range.count > 0));
}

test("Media opens, previews and saves an uploaded Markdown document in Chromium", { skip: !chromePath && !requireBrowser && "No installed Chrome or Chromium" }, async (t) => {
  if (!chromePath) assert.fail("STARTUP_TRACKER_REQUIRE_BROWSER=1 but Chrome or Chromium was not found");
  const server = await startServer();
  let chrome;
  let page;
  t.after(async () => {
    await page?.close();
    chrome?.close();
    await server.stop();
  });

  const startup = await createStartup(server.url, "Media document browser");
  const originalText = "# Original notes\n\nA temporary Markdown document for the browser test.\n";
  const uploadedResponse = await uploadFile(server.url, startup.id, "browser-notes.md", originalText, "text/markdown");
  if (uploadedResponse.status !== 200) assert.fail(await uploadedResponse.text());
  const uploaded = await uploadedResponse.json();
  const mediaId = "media-document-browser-file";
  const now = new Date().toISOString();
  const seeded = await saveOperations(server.url, startup.id, [{
    type: "upsert",
    section: "mediaItems",
    id: mediaId,
    baseRevision: 0,
    value: {
      id: mediaId,
      title: "Browser notes",
      type: "document",
      sourceType: "upload",
      filePath: uploaded.path,
      absolutePath: uploaded.absolutePath,
      externalPath: "",
      originalName: uploaded.originalName,
      storedName: uploaded.storedName,
      mimeType: uploaded.mimeType,
      size: uploaded.size,
      tags: [],
      notes: "Temporary uploaded Markdown fixture.",
      pinned: false,
      createdAt: now,
      updatedAt: now,
    },
  }]);
  assert.equal(seeded.status, 200, await seeded.text());

  chrome = await launchChrome(chromePath);
  page = await openPage(chrome.port);
  await page.send("Profiler.enable");
  await page.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await page.send("Page.navigate", { url: new URL(`/s/${startup.id}/`, server.url).href });

  assert.equal(await waitFor(() => evaluate(page, `document.readyState === "complete" && typeof window.StartupTrackerPage === "object" && document.querySelectorAll("[data-app-tab]").length === 6`), 15_000, 100), true, "the tracker shell and app boot load");
  await evaluate(page, `document.querySelector('[data-app-tab="extra"]').click()`);
  await evaluate(page, `document.querySelector('[data-extra-tab="media"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('[data-extra-tab="media"]').getAttribute("aria-selected") === "true" && Boolean(document.querySelector('#mediaList [data-media-id="${mediaId}"]'))`)), true, "Extra > Media lists the uploaded document");

  await evaluate(page, `document.querySelector('#mediaList [data-media-action="preview-document"][data-id="${mediaId}"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#mediaDocumentModal").classList.contains("open") && document.querySelector("#mediaDocumentInput").value === ${JSON.stringify(originalText)}`)), true, "the document opens and loads its Markdown content");
  assert.equal(await evaluate(page, `document.querySelector("#mediaDocumentModalTitle").textContent`), "Browser notes", "the document modal names the selected media item");
  assert.equal(await evaluate(page, `document.querySelector('#mediaDocumentPreview h1')?.textContent`), "Original notes", "the preview renders Markdown headings");
  assert.equal(await evaluate(page, `document.querySelector("#saveMediaDocumentModal").disabled`), true, "an unchanged document cannot be saved");

  await evaluate(page, `document.querySelector('#mediaDocumentModal [data-media-document-tab="edit"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#mediaDocumentPaneEdit').classList.contains("active") && document.querySelector('#mediaDocumentModal [data-media-document-tab="edit"]').getAttribute("aria-selected") === "true"`)), true, "the Edit tab activates");
  const editedText = "# Revised notes\n\nThis **previewed edit** is saved from Chromium.\n\n- First item\n- Second item\n";
  await evaluate(page, `(() => {
    const input = document.querySelector("#mediaDocumentInput");
    input.value = ${JSON.stringify(editedText)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  assert.equal(await waitFor(() => evaluate(page, `!document.querySelector("#saveMediaDocumentModal").disabled`)), true, "editing enables Save file");
  await evaluate(page, `document.querySelector('#mediaDocumentModal [data-media-document-tab="preview"]').click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector('#mediaDocumentPanePreview').classList.contains("active") && document.querySelector('#mediaDocumentPreview h1')?.textContent === "Revised notes" && document.querySelector('#mediaDocumentPreview strong')?.textContent === "previewed edit" && document.querySelectorAll('#mediaDocumentPreview li').length === 2`)), true, "the preview updates headings, emphasis and list items from the edited Markdown");

  await evaluate(page, `document.querySelector("#saveMediaDocumentModal").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#saveMediaDocumentModal").disabled`)), true, "saving marks the document clean");
  const served = await fetch(new URL(uploaded.path.slice(1), server.url));
  assert.equal(served.status, 200);
  assert.equal(await served.text(), editedText, "the uploaded file contains the saved Markdown");
  assert.equal(await waitFor(async () => {
    const response = await fetch(new URL(`api/s/${startup.id}/state`, server.url));
    const state = await response.json();
    return state.state?.mediaItems?.some((media) => media.id === mediaId && media.size === Buffer.byteLength(editedText, "utf8"));
  }, 10_000, 100), true, "the media record's new file size persists with the startup");

  await evaluate(page, `document.querySelector("#closeMediaDocumentModal").click()`);
  assert.equal(await waitFor(() => evaluate(page, `document.querySelector("#mediaDocumentModal").hidden`)), true, "the saved document closes without a discard prompt");

  const { result } = await page.send("Profiler.takePreciseCoverage");
  const scripts = localScripts(result, new URL(server.url).origin);
  const appUrl = pathToFileURL(path.join(PUBLIC, "app.js")).href;
  assert.ok(hasExecutedCode(scripts.find((entry) => entry.url === appUrl)), "the browser executed the media document workflow in public/app.js");

  // c8 reads raw V8 ScriptCoverage; only coverage runs write browser data.
  if (process.env.NODE_V8_COVERAGE && scripts.length) {
    fs.mkdirSync(process.env.NODE_V8_COVERAGE, { recursive: true });
    fs.writeFileSync(path.join(process.env.NODE_V8_COVERAGE, `coverage-${process.pid}-media-document-browser.json`), JSON.stringify({ result: scripts }));
  }
});
