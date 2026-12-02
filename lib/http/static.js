"use strict";

// Serves the browser files. Only public/ and content/ are reachable: never the
// code, the data folder, git metadata or plans. Every script and stylesheet URL
// on the page gets ?v=<content hash> at serve time, so the year-long cache on
// versioned URLs can never hand out stale code after an update.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { HttpError, PAGE_SECURITY_HEADERS } = require("./security");
const { mimeTypeFor } = require("./mime");

const COMPRESSIBLE = new Set([".html", ".css", ".js", ".json", ".svg", ".txt", ".md", ".markdown"]);
const CONTENT_EXTENSIONS = new Set([".json", ".md", ".txt", ".svg"]);

// Splits a URL path into safe segments, or throws. Rejects encoded traversal
// (%2e%2e, %2f, %5c), backslashes, NUL bytes and dot-files.
function safeSegments(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    throw new HttpError(400, "Malformed URL.", "badPath");
  }
  if (/%(?:2e|2f|5c|00)/i.test(decoded) || decoded.includes("\\") || decoded.includes("\0")) {
    throw new HttpError(400, "Malformed URL.", "badPath");
  }
  const segments = decoded.split("/").filter((segment) => segment !== "");
  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment.startsWith(".")) {
      throw new HttpError(404, "Not found", "notFound");
    }
  }
  return segments;
}

// Resolves a file inside root and refuses anything whose real path (after
// following symlinks) lies outside it.
async function resolveInside(root, segments) {
  const candidate = path.join(root, ...segments);
  let realFile;
  let realRoot;
  try {
    [realFile, realRoot] = await Promise.all([fs.promises.realpath(candidate), fs.promises.realpath(root)]);
  } catch {
    return null;
  }
  const relative = path.relative(realRoot, realFile);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  const stats = await fs.promises.stat(realFile).catch(() => null);
  if (!stats || !stats.isFile()) return null;
  return { filePath: realFile, stats };
}

function createStaticHandler({ publicDir, contentDir, sendBody, sendNotModified }) {
  const hashCache = new Map();
  const publicRoot = fs.realpathSync.native(publicDir);
  const stylesFile = path.join(publicRoot, "styles.css");
  let stylesBundleCache = null;
  let buildingStylesBundle = false;

  function fileKey(filePath) {
    try {
      const stats = fs.statSync(filePath, { bigint: true });
      if (!stats.isFile()) return null;
      return `${stats.dev}:${stats.ino}:${stats.mtimeNs}:${stats.ctimeNs}:${stats.size}`;
    } catch {
      return null;
    }
  }

  function cssImportFile(rawUrl, baseFile) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(rawUrl)) return null;
    const importPath = rawUrl.split(/[?#]/, 1)[0];
    if (!/\.css$/i.test(importPath)) return null;
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(importPath);
    } catch {
      return null;
    }
    const target = path.resolve(decodedPath.startsWith("/") ? publicRoot : path.dirname(baseFile), decodedPath.replace(/^\/+/, ""));
    const relative = path.relative(publicRoot, target);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    try {
      const realFile = fs.realpathSync.native(target);
      const realRelative = path.relative(publicRoot, realFile);
      if (realRelative === ".." || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative) || !fs.statSync(realFile).isFile()) return { target, realFile: null };
      return { target, realFile };
    } catch {
      return { target, realFile: null };
    }
  }

  function rebaseCssUrls(css, baseFile) {
    return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (match, quote, rawUrl) => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(rawUrl)) return match;
      const pathname = rawUrl.split(/[?#]/, 1)[0];
      const target = path.resolve(path.dirname(baseFile), pathname);
      const relative = path.relative(publicRoot, target);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return match;
      const suffix = rawUrl.slice(pathname.length);
      const rebased = `/${relative.split(path.sep).join("/")}${suffix}`;
      return `url(${quote}${rebased}${quote})`;
    });
  }

  function bundleStylesheet() {
    if (stylesBundleCache && stylesBundleCache.dependencies.every(({ filePath, key }) => fileKey(filePath) === key)) return stylesBundleCache;
    const dependencies = new Map([[stylesFile, fileKey(stylesFile)]]);
    const source = fs.readFileSync(stylesFile, "utf8");
    let canBundle = true;
    buildingStylesBundle = true;
    let text;
    try {
      const bundled = source.replace(/@import\s+url\((["']?)([^"')]+)\1\)\s*;/gi, (match, quote, rawUrl) => {
        const imported = cssImportFile(rawUrl, stylesFile);
        if (!imported) {
          canBundle = false;
          return match;
        }
        dependencies.set(imported.target, fileKey(imported.target));
        if (!imported.realFile || path.relative(stylesFile, imported.realFile) === "") {
          canBundle = false;
          return match;
        }
        dependencies.set(imported.realFile, fileKey(imported.realFile));
        const css = fs.readFileSync(imported.realFile, "utf8");
        // A nested import keeps its base URL, so the whole manifest stays linked.
        if (/@import\s/i.test(css)) {
          canBundle = false;
          return match;
        }
        return `\n${rebaseCssUrls(css, imported.realFile)}\n`;
      });
      text = canBundle && !/@import\s/i.test(bundled) ? versionCss(bundled, stylesFile) : versionCss(source, stylesFile);
    } finally {
      buildingStylesBundle = false;
    }
    const digest = crypto.createHash("sha256").update(text).digest("hex");
    stylesBundleCache = {
      text,
      hash: digest.slice(0, 12),
      etag: `W/"${digest.slice(0, 16)}"`,
      dependencies: [...dependencies].map(([filePath, key]) => ({ filePath, key })),
    };
    return stylesBundleCache;
  }

  function contentHash(filePath) {
    const key = fileKey(filePath);
    if (!key) return "";
    if (path.basename(filePath) === "styles.css" && path.relative(stylesFile, fs.realpathSync.native(filePath)) === "") return bundleStylesheet().hash;
    if (hashCache.has(filePath) && hashCache.get(filePath).key === key) return hashCache.get(filePath).hash;
    const hash = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").slice(0, 12);
    hashCache.set(filePath, { key, hash });
    return hash;
  }

  // Local URL of a .js or .css file, relative to the document it appears in.
  function versionUrl(rawUrl, baseFile) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(rawUrl)) return rawUrl;
    const [withoutHash] = rawUrl.split("#");
    const [pathname] = withoutHash.split("?");
    if (!/\.(?:js|css)$/i.test(pathname)) return rawUrl;
    const target = pathname.startsWith("/")
      ? path.join(publicRoot, pathname.replace(/^\/+/, ""))
      : path.join(path.dirname(baseFile), pathname);
    const relative = path.relative(publicRoot, target);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return rawUrl;
    let realFile;
    try {
      realFile = fs.realpathSync.native(target);
    } catch {
      return rawUrl;
    }
    const realRelative = path.relative(publicRoot, realFile);
    if (realRelative === ".." || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) return rawUrl;
    if (buildingStylesBundle && path.relative(stylesFile, realFile) === "") return rawUrl;
    const hash = contentHash(realFile);
    return hash ? `${pathname}?v=${hash}` : rawUrl;
  }

  function versionHtml(html, baseFile) {
    return html.replace(/(<(?:script|link)\b[^>]*?\s(?:src|href)=")([^"]+)(")/gi, (match, before, url, after) => `${before}${versionUrl(url, baseFile)}${after}`);
  }

  function versionCss(css, baseFile) {
    return css.replace(/@import\s+url\((["']?)([^"')]+)\1\)/g, (match, quote, url) => `@import url(${quote}${versionUrl(url, baseFile)}${quote})`);
  }

  async function serve(req, res, url) {
    const segments = safeSegments(url.pathname);
    let root = publicDir;
    let fileSegments = segments.length ? segments : ["index.html"];
    if (segments[0] === "content") {
      root = contentDir;
      fileSegments = segments.slice(1);
      if (!fileSegments.length || !CONTENT_EXTENSIONS.has(path.extname(fileSegments[fileSegments.length - 1]).toLowerCase())) {
        throw new HttpError(404, "Not found", "notFound");
      }
    }
    const resolved = await resolveInside(root, fileSegments);
    if (!resolved) throw new HttpError(404, "Not found", "notFound");
    const { filePath, stats } = resolved;
    const ext = path.extname(filePath).toLowerCase();
    const isPage = ext === ".html";
    const isVersioned = /(?:^|[?&])v=[^&]+/.test(url.search || "");

    const headers = {
      "Content-Type": mimeTypeFor(ext),
      "Cache-Control": isVersioned ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...(isPage ? PAGE_SECURITY_HEADERS : {}),
    };

    if (isPage || ext === ".css") {
      // The page depends on asset hashes, and styles.css imports are bundled inline.
      const isStylesheet = path.relative(stylesFile, filePath) === "";
      const cssBundle = isStylesheet ? bundleStylesheet() : null;
      let text = isPage
        ? versionHtml(await fs.promises.readFile(filePath, "utf8"), filePath)
        : cssBundle ? cssBundle.text : versionCss(await fs.promises.readFile(filePath, "utf8"), filePath);
      const etag = cssBundle ? cssBundle.etag : `W/"${crypto.createHash("sha256").update(text).digest("hex").slice(0, 16)}"`;
      headers.ETag = etag;
      if (etagListIncludes(req.headers["if-none-match"], etag)) {
        sendNotModified(res, { ETag: etag, "Cache-Control": headers["Cache-Control"] });
        return;
      }
      sendBody(res, Buffer.from(text, "utf8"), 200, headers, `${filePath}:${etag}`);
      return;
    }

    const etag = `W/"${stats.mtimeMs.toString(36)}-${stats.size.toString(36)}"`;
    headers.ETag = etag;
    if (etagListIncludes(req.headers["if-none-match"], etag)) {
      sendNotModified(res, { ETag: etag, "Cache-Control": headers["Cache-Control"] });
      return;
    }
    if (COMPRESSIBLE.has(ext)) {
      const body = await fs.promises.readFile(filePath);
      sendBody(res, body, 200, headers, `${filePath}:${stats.mtimeMs}:${stats.size}`);
      return;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  }

  return { serve, versionHtml, versionCss, contentHash };
}

function etagListIncludes(headerValue, etag) {
  return String(headerValue || "").split(",").map((value) => value.trim()).includes(etag);
}

module.exports = { createStaticHandler, safeSegments, resolveInside };
