"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createStaticHandler } = require("../lib/http/static");

function responseCapture() {
  return {
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  };
}

test("static CSS expands local imports and changes its version when an imported file changes", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-static-handler-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const publicDir = path.join(root, "public");
  const contentDir = path.join(root, "content");
  const nestedDir = path.join(publicDir, "styles", "nested");
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.mkdirSync(contentDir);
  fs.mkdirSync(path.join(publicDir, "assets"));
  fs.writeFileSync(path.join(publicDir, "styles.css"), '@import url("./styles/base.css");\n@import url("./styles/nested/theme.css");\n.shell { color: green; }');
  fs.writeFileSync(path.join(publicDir, "styles", "base.css"), '.base { display: block; background: url("../assets/base.png"); }');
  fs.writeFileSync(path.join(nestedDir, "theme.css"), '.theme { color: blue; background: url("../../assets/theme.png?variant=1#icon"); }');

  const handler = createStaticHandler({ publicDir, contentDir, sendBody: (res, body, status, headers) => {
    res.writeHead(status, headers);
    res.end(body);
  }, sendNotModified: (res, headers) => {
    res.writeHead(304, headers);
    res.end();
  } });
  const html = '<link rel="stylesheet" href="/styles.css">';
  const versionedHtml = handler.versionHtml(html, path.join(publicDir, "index.html"));
  const firstVersion = versionedHtml.match(/styles\.css\?v=([a-f0-9]{12})/)[1];
  const firstResponse = responseCapture();
  await handler.serve({ headers: {} }, firstResponse, new URL(`http://tracker/styles.css?v=${firstVersion}`));
  assert.equal(firstResponse.status, 200);
  assert.doesNotMatch(firstResponse.body.toString(), /@import\s/);
  assert.match(firstResponse.body.toString(), /\.theme \{ color: blue;/);
  assert.match(firstResponse.body.toString(), /\.base \{ display: block;/);
  assert.match(firstResponse.body.toString(), /url\("\/assets\/theme\.png\?variant=1#icon"\)/, "relative asset URLs keep their original base file");

  fs.writeFileSync(path.join(nestedDir, "theme.css"), ".theme { color: midnightblue; }");
  const changedHtml = handler.versionHtml(html, path.join(publicDir, "index.html"));
  const secondVersion = changedHtml.match(/styles\.css\?v=([a-f0-9]{12})/)[1];
  assert.notEqual(secondVersion, firstVersion, "the immutable parent URL includes nested stylesheet content");
  const secondResponse = responseCapture();
  await handler.serve({ headers: {} }, secondResponse, new URL(`http://tracker/styles.css?v=${secondVersion}`));
  assert.match(secondResponse.body.toString(), /midnightblue/);
});

test("static CSS imports cannot read through symlinks outside public/", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-static-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const publicDir = path.join(root, "public");
  const contentDir = path.join(root, "content");
  fs.mkdirSync(path.join(publicDir, "styles"), { recursive: true });
  fs.mkdirSync(contentDir);
  fs.writeFileSync(path.join(publicDir, "styles", "before.css"), ".before { color: green; }");
  fs.writeFileSync(path.join(publicDir, "styles", "after.css"), ".after { color: blue; }");
  const outsideCss = path.join(root, "private.css");
  fs.writeFileSync(outsideCss, ".secret { content: 'private'; }");
  fs.symlinkSync(outsideCss, path.join(publicDir, "styles", "private.css"));
  fs.writeFileSync(path.join(publicDir, "styles.css"), '@import url("./styles/before.css");\n@import url("./styles/private.css");\n@import url("./styles/after.css");');

  const handler = createStaticHandler({ publicDir, contentDir, sendBody: (res, body, status, headers) => {
    res.writeHead(status, headers);
    res.end(body);
  }, sendNotModified: (res, headers) => {
    res.writeHead(304, headers);
    res.end();
  } });
  const response = responseCapture();
  await handler.serve({ headers: {} }, response, new URL("http://tracker/styles.css"));
  assert.match(response.body.toString(), /@import url\("\.\/styles\/before\.css\?v=[a-f0-9]{12}"\);\s*@import url\("\.\/styles\/private\.css"\);\s*@import url\("\.\/styles\/after\.css\?v=[a-f0-9]{12}"\);/);
  assert.doesNotMatch(response.body.toString(), /\.before\s*\{|\.after\s*\{/, "fallback keeps the entire manifest in import order");
  assert.doesNotMatch(response.body.toString(), /content: 'private'/);
});

test("a missing stylesheet import stays missing until it appears, then changes the parent hash", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-static-missing-css-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const publicDir = path.join(root, "public");
  const alias = path.join(root, "public-alias");
  const contentDir = path.join(root, "content");
  fs.mkdirSync(path.join(publicDir, "styles"), { recursive: true });
  fs.mkdirSync(contentDir);
  fs.symlinkSync(publicDir, alias, "junction");
  const stylesFile = path.join(alias, "styles.css");
  fs.writeFileSync(stylesFile, '@import url("./styles/missing.css");');

  const handler = createStaticHandler({ publicDir: alias, contentDir, sendBody: (res, body, status, headers) => {
    res.writeHead(status, headers);
    res.end(body);
  }, sendNotModified: (res, headers) => {
    res.writeHead(304, headers);
    res.end();
  } });
  const originalHash = handler.contentHash(stylesFile);
  const missingResponse = responseCapture();
  await handler.serve({ headers: {} }, missingResponse, new URL("http://tracker/styles.css"));
  assert.match(missingResponse.body.toString(), /@import url\("\.\/styles\/missing\.css"\);/);

  fs.writeFileSync(path.join(publicDir, "styles", "missing.css"), ".now-present { color: purple; }");
  assert.notEqual(handler.contentHash(stylesFile), originalHash);
  const presentResponse = responseCapture();
  await handler.serve({ headers: {} }, presentResponse, new URL("http://tracker/styles.css"));
  assert.match(presentResponse.body.toString(), /\.now-present \{ color: purple; \}/);
});
