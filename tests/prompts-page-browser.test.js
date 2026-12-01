"use strict";

// Exercise prompts-page.js through its browser entry point and delegated DOM events.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const PromptRender = require("../public/js/prompt-render.js");

const sourcePath = path.join(__dirname, "../public/js/prompts-page.js");
const shipped = {
  "built-in": { prompts: [
    { id: "research", name: "Research", body: "Company: {{STARTUP_NAME}}\n\nFind targets:\n{{SEARCH_FOCUS}}\n\n{{TRACKER_ACCESS}}", description: "Research a target." },
    { id: "quick-note", name: "Quick note", body: "Review {{STARTUP_NAME}}.", sections: ["mk"] },
  ] },
  presets: { presets: [
    { id: "supplier-search", name: "Supplier search", section: "mk", promptId: "research", description: "Find suppliers", whenToUse: "When you know the sector", scope: { coverage: "allEnabled", taxonomy: [] }, examples: { SEARCH_FOCUS: [] } },
    { id: "robotics-search", name: "Robotics search", section: "mk", promptId: "research", scope: { coverage: "nodes", taxonomy: ["mk.robotics", "po.hidden"] }, examples: {} },
    { id: "general-search", name: "General search", section: "general", promptId: "research", scope: { coverage: "allEnabled", taxonomy: [] }, examples: { SEARCH_FOCUS: ["supplier-example"] }, examplesBySection: { po: { SEARCH_FOCUS: ["program-example"] } } },
    { id: "hidden-preset", name: "Hidden preset", section: "po", promptId: "research", scope: { coverage: "nodes", taxonomy: ["po.hidden"] }, examples: {} },
  ] },
  examples: { examples: [
    { id: "supplier-example", variable: "SEARCH_FOCUS", label: "Find suppliers", text: "Find {{SECTOR}} suppliers." },
    { id: "program-example", variable: "SEARCH_FOCUS", label: "Find programs", text: "Find {{COUNTRY}} programs." },
    { id: "topic-example", variable: "SEARCH_FOCUS", label: "Choose a topic", text: "Research [write it here before running]." },
  ] },
  variables: { variables: [{ name: "SEARCH_FOCUS", description: "Research focus" }] },
  "constraints-tips": { tips: [] },
};

class BrowserContainer {
  constructor(document) {
    this.listeners = {};
    this.document = document;
    this.html = "";
    this.body = { innerHTML: "" };
    this.count = { textContent: "" };
    this.meta = { innerHTML: "" };
    this.message = { textContent: "" };
    this.scopeSummary = { textContent: "" };
    this.picker = {};
    this.search = { value: "" };
    this.draftName = { value: "", focus() {} };
    this.draftBody = { value: "", focus() {} };
    this.importText = { value: "", focus() {} };
    this.promptImport = { scrollIntoView: () => { this.importScrolls += 1; } };
    this.importScrolls = 0;
    this.previewPane = { scrollTop: 0 };
    this.rail = {
      outerHTML: "",
      querySelector: (selector) => selector === ".prompt-library-body" ? this.body : selector === ".prompt-library-count" ? this.count : null,
    };
    this.panel = {
      get innerHTML() { return this.html; },
      set innerHTML(value) { this.html = value; },
      contains: (element) => element === this.previewPane,
      querySelector: (selector) => selector === "[data-preview-content]" && this.panel.html.includes("data-preview-content") ? this.previewPane : null,
    };
  }

  set innerHTML(value) {
    this.html = value;
    const panel = value.match(/<div class="prompt-panel" id="promptPanel"[^>]*>([\s\S]*)<\/div>\s*<\/section>/);
    this.panel.innerHTML = panel?.[1] || "";
    const count = value.match(/<span class="prompt-library-count">(\d+)<\/span>/);
    this.count.textContent = count?.[1] || "";
    const message = value.match(/<p class="prompt-message[^>]*data-prompt-message[^>]*>([\s\S]*?)<\/p>/);
    this.message.textContent = message?.[1] || "";
  }

  get innerHTML() { return this.html; }

  addEventListener(type, listener) {
    (this.listeners[type] ||= []).push(listener);
  }

  dispatch(type, target) {
    return Promise.all((this.listeners[type] || []).map((listener) => listener({ target })));
  }

  contains() { return false; }

  querySelector(selector) {
    const allHtml = `${this.html}\n${this.panel.innerHTML}`;
    if (selector === "[data-prompt-panel]") return this.html.includes("data-prompt-panel") ? this.panel : null;
    if (selector === "[data-prompt-meta]") return this.html.includes("data-prompt-meta") ? this.meta : null;
    if (selector === "[data-prompt-message]") return this.html.includes("data-prompt-message") ? this.message : null;
    if (selector === ".prompt-library") return this.html.includes('class="prompt-library"') ? this.rail : null;
    if (selector === ".prompt-library-body") return this.html.includes("prompt-library-body") ? this.body : null;
    if (selector === ".prompt-library-count") return this.html.includes("prompt-library-count") ? this.count : null;
    if (selector === "[data-preset-search]") return this.html.includes("data-preset-search") ? this.search : null;
    if (selector === "#promptRunsMount") return this.panel.innerHTML.includes('id="promptRunsMount"') ? {} : null;
    if (selector === "#promptScopePicker") return allHtml.includes('id="promptScopePicker"') ? this.picker : null;
    if (selector === "[data-prompt-scope-summary]") return allHtml.includes("data-prompt-scope-summary") ? this.scopeSummary : null;
    if (selector === "[data-draft-name]") return allHtml.includes("data-draft-name") ? this.draftName : null;
    if (selector === "[data-draft-body]") return allHtml.includes("data-draft-body") ? this.draftBody : null;
    if (selector === "[data-import-text]") return allHtml.includes("data-import-text") ? this.importText : null;
    if (selector === ".prompt-import") return allHtml.includes('class="prompt-import"') ? this.promptImport : null;
    return null;
  }
}

function eventTarget({ dataset = {}, matches = [], value = "", checked = false, files, open = false } = {}) {
  const target = {
    dataset,
    value,
    checked,
    files,
    open,
    matches(selector) {
      if (matches.includes(selector)) return true;
      if (selector === "[data-preset]") return dataset.preset !== undefined;
      if (selector === "[data-prompt-view]") return dataset.promptView !== undefined;
      if (selector === "[data-runs-scope]") return dataset.runsScope !== undefined;
      if (selector === "[data-prompt-action]") return dataset.promptAction !== undefined;
      if (selector === "[data-example-group]") return dataset.exampleGroup !== undefined;
      if (selector === "[data-profile-details]") return dataset.profileDetails !== undefined;
      return false;
    },
    closest(selector) { return this.matches(selector) ? this : null; },
  };
  return target;
}

function createBrowser({
  token = async () => ({ token: "sta_test", expiresAt: "tomorrow" }),
  copyText = async () => {},
  plainText = (text) => text,
  confirm = async () => true,
  prompt = () => "Saved preset",
  fetchError = "",
  parseImport = (text) => {
    try { return { entries: JSON.parse(text).targets || [] }; } catch { return { error: "invalid JSON" }; }
  },
  checkImport = (entries) => entries.map((values, index) => ({ index, values, section: values.section || "mk", ok: values.name !== "Invalid", problems: values.name === "Invalid" ? ["missing link"] : [], warnings: [], duplicateOf: null })),
  deletePrompt = async () => true,
} = {}) {
  const fetches = [];
  const document = {
    activeElement: null,
    createElement: (tag) => tag === "a" ? { href: "", download: "", click() { downloads.push({ href: this.href, download: this.download }); } } : {},
  };
  const downloads = [];
  const revokedUrls = [];
  const container = new BrowserContainer(document);
  const savedUi = [];
  const copied = [];
  const tokens = [];
  const pickerMounts = [];
  const mountedRuns = [];
  const destroyedRuns = [];
  const runRequests = [];
  const importedRows = [];
  const profileOpens = [];
  const confirmations = [];
  const counted = [];
  let shared = { prompts: [], presets: [], examples: [] };
  let id = 0;
  const sandbox = {
    module: { exports: {} },
    document,
    location: { origin: "http://tracker.test" },
    fetch: async (url) => {
      fetches.push(url);
      if (fetchError) throw new Error(fetchError);
      const name = path.basename(url, ".json");
      return { ok: true, json: async () => shipped[name] };
    },
    setTimeout: (callback) => { callback(); return 1; },
    clearTimeout,
    Blob,
    URL: { createObjectURL: () => "blob:prompts", revokeObjectURL: (url) => revokedUrls.push(url) },
    crypto: { randomUUID: () => `generated-${++id}` },
    prompt,
    StartupTrackerDialog: { confirm: async (message, options) => { confirmations.push({ message, options }); return confirm(); } },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), sandbox, { filename: sourcePath });
  const taxonomy = {
    get: (id) => id === "mk.robotics" ? { id, level: "category" } : null,
    isEnabled: (id) => id !== "po.hidden",
    categories: (section) => section === "mk" ? [{ id: "mk.robotics", name: "Robotics" }] : [{ id: "po.programs", name: "Programs" }],
    children: () => [],
    leaves: (ids) => ids,
    inBranch: (ids, parent) => ids.includes(parent),
    name: (id) => id === "mk.robotics" ? "Robotics" : id,
    description: () => "",
    pathLabel: (id) => id,
  };
  const hooks = {
    t: (key, params) => params?.message ? `${key}: ${params.message}` : key,
    shared: () => shared,
    saveShared(changes) {
      shared = { ...shared, ...changes };
    },
    loadUi: () => ({}),
    saveUi: (value) => savedUi.push(JSON.parse(JSON.stringify(value))),
    profile: () => ({ name: "Northwind Robotics", industry: "Robotics", aiContext: "No paid listings." }),
    startupName: () => "Northwind Robotics",
    startupId: "northwind-1",
    timeZone: () => "Europe/Paris",
    today: () => "2026-10-20",
    Taxonomy: taxonomy,
    TaxonomyPicker: { create: (holder, options) => pickerMounts.push({ holder, options }) },
    PromptRender,
    AiImport: { formatExample: () => '{"targets":[]}', parse: parseImport },
    renderMarkdown: (text) => text,
    plainText,
    async createToken() {
      tokens.push(true);
      return token();
    },
    async copyText(text) {
      copied.push(text);
      return copyText(text);
    },
    formatTimestamp: (value) => value,
    checkImport,
    importRows: (rows) => { importedRows.push(rows); return rows.length; },
    deletePrompt: async (prompt) => {
      const deleted = await deletePrompt(prompt);
      if (deleted) shared = { ...shared, prompts: shared.prompts.filter((entry) => entry.id !== prompt.id) };
      return deleted;
    },
    openProfile: () => profileOpens.push(true),
    runWith: (request) => runRequests.push(request),
    mountRuns: (holder, options) => {
      mountedRuns.push(options);
      return { runId: options.openRunId || "active-run", destroy: () => destroyedRuns.push(options) };
    },
    counted: (count) => counted.push(count),
  };
  const page = sandbox.module.exports.create(container, hooks);
  return { page, container, fetches, savedUi, copied, tokens, pickerMounts, mountedRuns, destroyedRuns, runRequests, importedRows, profileOpens, confirmations, counted, downloads, revokedUrls, document, get shared() { return shared; } };
}

const click = (browser, target) => browser.container.dispatch("click", target);
const change = (browser, target) => browser.container.dispatch("change", target);
const input = (browser, target) => browser.container.dispatch("input", target);
const toggle = (browser, target) => browser.container.dispatch("toggle", target);
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("the browser page loads presets, saves setup choices and renders them in preview", async () => {
  const browser = createBrowser();
  await browser.page.load();

  assert.equal(browser.fetches.length, 5);
  assert.match(browser.container.innerHTML, /Company: Northwind Robotics/);
  assert.match(browser.container.innerHTML, /data-prompt-panel/);

  click(browser, eventTarget({ dataset: { preset: "supplier-search" } }));
  assert.equal(browser.page.ui.presetId, "supplier-search");
  assert.equal(browser.savedUi.at(-1).presetId, "supplier-search");
  assert.match(browser.container.innerHTML, /Supplier search/);

  click(browser, eventTarget({ dataset: { promptView: "setup" } }));
  assert.equal(browser.pickerMounts.length, 1, "the category picker mounts on the Setup tab");
  browser.pickerMounts[0].options.onChange(["mk.robotics"]);
  assert.deepEqual(browser.page.ui.picks, ["mk.robotics"]);
  assert.equal(browser.container.scopeSummary.textContent, "Robotics");

  change(browser, eventTarget({ matches: ["[data-example]"], dataset: { variable: "SEARCH_FOCUS", example: "supplier-example" }, checked: true }));
  assert.deepEqual(browser.page.ui.selections.SEARCH_FOCUS, ["supplier-example"]);
  await change(browser, eventTarget({ matches: ["[data-example]"], dataset: { variable: "SEARCH_FOCUS", example: "supplier-example" }, checked: false }));
  await change(browser, eventTarget({ matches: ["[data-example]"], dataset: { variable: "SEARCH_FOCUS", example: "supplier-example" }, checked: true }));
  await change(browser, eventTarget({ matches: ["[data-example]"], dataset: { variable: "SEARCH_FOCUS", example: "topic-example" }, checked: true }));
  input(browser, eventTarget({ matches: ["[data-fill]"], dataset: { fill: "topic-example" }, value: "reusable packaging" }));
  assert.equal(browser.page.ui.fills["topic-example"], "reusable packaging");
  input(browser, eventTarget({ matches: ["[data-extra]"], dataset: { extra: "SEARCH_FOCUS" }, value: "Exclude marketplaces." }));
  assert.equal(browser.savedUi.at(-1).extra.SEARCH_FOCUS, "Exclude marketplaces.");
  await toggle(browser, eventTarget({ dataset: { exampleGroup: "SEARCH_FOCUS" }, open: true }));
  await toggle(browser, eventTarget({ dataset: { profileDetails: true }, open: false }));
  assert.equal(browser.page.ui.openGroups["example:SEARCH_FOCUS"], true);
  assert.equal(browser.page.ui.openGroups.profile, false);

  click(browser, eventTarget({ dataset: { promptView: "preview" } }));
  assert.match(browser.container.panel.innerHTML, /Find Robotics suppliers\./);
  assert.match(browser.container.panel.innerHTML, /Research reusable packaging\./);
  assert.match(browser.container.panel.innerHTML, /Exclude marketplaces\./);
  assert.match(browser.container.panel.innerHTML, /Northwind Robotics/);
});

test("copy uses a short lived token for agents and avoids making one for chat", async () => {
  const browser = createBrowser({ plainText: (text) => `plain:${text}` });
  await browser.page.load();
  click(browser, eventTarget({ dataset: { preset: "supplier-search" } }));
  click(browser, eventTarget({ dataset: { promptAction: "copy" } }));
  await flush();

  assert.equal(browser.tokens.length, 1);
  assert.match(browser.copied[0], /^plain:/);
  assert.match(browser.copied[0], /Bearer sta_test/);
  assert.match(browser.container.message.textContent, /prompts\.copiedWithToken/);

  change(browser, eventTarget({ matches: ["[data-prompt-mode]"], value: "chat" }));
  click(browser, eventTarget({ dataset: { promptAction: "copy" } }));
  await flush();
  assert.equal(browser.tokens.length, 1);
  assert.match(browser.copied[1], /\{"targets":\[\]\}/);
  assert.doesNotMatch(browser.copied[1], /Bearer sta_test/);
  assert.match(browser.container.message.textContent, /prompts\.copied$/);

  click(browser, eventTarget({ dataset: { promptAction: "copy-markdown" } }));
  await flush();
  assert.equal(browser.tokens.length, 1);
  assert.doesNotMatch(browser.copied[2], /^plain:/);
});

test("token and clipboard failures reach the status message", async () => {
  const browser = createBrowser({ token: async () => { throw new Error("offline"); } });
  await browser.page.load();
  click(browser, eventTarget({ dataset: { promptAction: "copy" } }));
  await flush();

  assert.equal(browser.copied.length, 0);
  assert.match(browser.container.message.textContent, /prompts\.tokenFailed: offline/);

  const clipboard = createBrowser({ copyText: async () => { throw new Error("denied"); } });
  await clipboard.page.load();
  change(clipboard, eventTarget({ matches: ["[data-prompt-mode]"], value: "chat" }));
  click(clipboard, eventTarget({ dataset: { promptAction: "copy" } }));
  await flush();
  assert.match(clipboard.container.message.textContent, /prompts\.copyFailed/);
});

test("the script also exposes its API when loaded without CommonJS", () => {
  const browser = {};
  browser.globalThis = browser;
  vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), browser, { filename: sourcePath });
  assert.equal(typeof browser.StartupTrackerPromptsPage.create, "function");
});

test("search, hidden presets and page refresh follow browser focus", async () => {
  const browser = createBrowser();
  await browser.page.load();
  assert.equal(browser.container.count.textContent, "3");
  assert.deepEqual(browser.page.tips(), { tips: [] });

  click(browser, eventTarget({ dataset: { promptAction: "toggle-all" } }));
  assert.equal(browser.page.ui.showAll, true);
  assert.match(browser.container.innerHTML, /Hidden preset/);

  const search = eventTarget({ matches: ["[data-preset-search]"], value: "hidden" });
  input(browser, search);
  assert.equal(browser.container.count.textContent, "1");
  assert.match(browser.container.body.innerHTML, /Hidden preset/);
  browser.document.activeElement = browser.container.search;
  browser.page.render();
  assert.match(browser.container.body.innerHTML, /Hidden preset/);
  assert.equal(browser.counted.at(-1), 4);

  input(browser, eventTarget({ matches: ["[data-preset-search]"], value: "no match" }));
  assert.equal(browser.container.count.textContent, "0");
  assert.match(browser.container.body.innerHTML, /prompts\.noSearchResults/);

  browser.document.activeElement = null;
  browser.page.render();
  browser.container.previewPane.scrollTop = 27;
  const before = browser.container.panel.innerHTML;
  browser.document.activeElement = browser.container.previewPane;
  browser.page.render();
  assert.equal(browser.container.panel.innerHTML, before, "a live preview keeps focus when synced");
  browser.document.activeElement = null;
  browser.page.render();
  assert.equal(browser.container.previewPane.scrollTop, 27, "refresh preserves the preview scroll position");

  click(browser, eventTarget({ dataset: { preset: "general-search" } }));
  await change(browser, eventTarget({ matches: ["input[name=promptSection]"], value: "po" }));
  assert.equal(browser.page.ui.section, "po");
  assert.deepEqual(JSON.parse(JSON.stringify(browser.page.ui.selections.SEARCH_FOCUS)), ["program-example"]);
  click(browser, eventTarget({ dataset: { preset: "robotics-search" } }));
  assert.deepEqual(browser.page.ui.picks, ["mk.robotics"], "disabled taxonomy nodes do not enter the preset scope");
  await change(browser, eventTarget({ matches: ["[data-prompt-select]"], value: "quick-note" }));
  assert.equal(browser.page.ui.promptId, "quick-note");
});

test("built-in edits can be saved, reset and replaced by a custom prompt", async () => {
  const browser = createBrowser();
  await browser.page.load();

  click(browser, eventTarget({ dataset: { promptView: "edit" } }));
  browser.container.draftName.value = "Research for Northwind";
  browser.container.draftBody.value = "Check {{STARTUP_NAME}} for robotics suppliers.";
  input(browser, eventTarget({ matches: ["[data-draft-body], [data-draft-name]"] }));
  assert.equal(browser.page.ui.draft.body, browser.container.draftBody.value);
  click(browser, eventTarget({ dataset: { promptAction: "save-prompt" } }));
  assert.equal(browser.shared.prompts[0].name, "Research for Northwind");
  assert.equal(browser.shared.prompts[0].editOf, "research");
  assert.match(browser.container.message.textContent, /prompts\.saved/);

  click(browser, eventTarget({ dataset: { promptView: "edit" } }));
  browser.container.draftName.value = "Discard this";
  browser.container.draftBody.value = "Discard this too";
  input(browser, eventTarget({ matches: ["[data-draft-body], [data-draft-name]"] }));
  click(browser, eventTarget({ dataset: { promptAction: "cancel-edit" } }));
  assert.equal(browser.page.ui.draft, null);
  assert.equal(browser.shared.prompts[0].name, "Research for Northwind");

  click(browser, eventTarget({ dataset: { promptView: "setup" } }));
  click(browser, eventTarget({ dataset: { promptAction: "reset-prompt" } }));
  await flush();
  assert.equal(browser.shared.prompts.length, 0);
  assert.match(browser.container.message.textContent, /prompts\.resetDone/);

  click(browser, eventTarget({ dataset: { promptAction: "new-prompt" } }));
  assert.equal(browser.page.ui.promptId, "generated-1");
  assert.equal(browser.page.ui.view, "edit");
  browser.container.draftName.value = "My prompt";
  browser.container.draftBody.value = "Check {{STARTUP_NAME}}.";
  input(browser, eventTarget({ matches: ["[data-draft-body], [data-draft-name]"] }));
  click(browser, eventTarget({ dataset: { promptAction: "save-prompt" } }));
  assert.equal(browser.shared.prompts[0].name, "My prompt");
  assert.ok(browser.shared.prompts[0].createdAt);

  click(browser, eventTarget({ dataset: { promptView: "setup" } }));
  click(browser, eventTarget({ dataset: { promptAction: "delete-prompt" } }));
  await flush();
  assert.equal(browser.shared.prompts.length, 0);
  assert.equal(browser.page.ui.promptId, "target-research");
});

test("saved presets, examples, profile links and prompt pack export work together", async () => {
  const browser = createBrowser();
  await browser.page.load();
  click(browser, eventTarget({ dataset: { preset: "supplier-search" } }));
  click(browser, eventTarget({ dataset: { promptView: "setup" } }));
  browser.pickerMounts.at(-1).options.onChange(["mk.robotics"]);
  input(browser, eventTarget({ matches: ["[data-extra]"], dataset: { extra: "SEARCH_FOCUS" }, value: "Prefer manufacturers with verified robotics experience." }));
  click(browser, eventTarget({ dataset: { promptAction: "save-example", variable: "SEARCH_FOCUS" } }));
  assert.equal(browser.shared.examples[0].label, "Prefer manufacturers with verified robotics expe…");
  assert.deepEqual(JSON.parse(JSON.stringify(browser.page.ui.selections.SEARCH_FOCUS)), ["generated-1"]);

  click(browser, eventTarget({ dataset: { promptAction: "save-preset" } }));
  assert.equal(browser.shared.presets[0].name, "Saved preset");
  assert.deepEqual(JSON.parse(JSON.stringify(browser.shared.presets[0].scope)), { coverage: "nodes", taxonomy: ["mk.robotics"] });
  assert.equal(browser.page.ui.presetId, "generated-2");

  click(browser, eventTarget({ dataset: { promptAction: "delete-preset" } }));
  await flush();
  assert.equal(browser.shared.presets.length, 0);
  assert.equal(browser.confirmations.at(-1).options.danger, true);

  click(browser, eventTarget({ dataset: { promptAction: "open-profile" } }));
  assert.equal(browser.profileOpens.length, 1);
  click(browser, eventTarget({ dataset: { promptAction: "delete-example", id: "generated-1" } }));
  await flush();
  assert.equal(browser.shared.examples.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(browser.page.ui.selections.SEARCH_FOCUS)), []);

  click(browser, eventTarget({ dataset: { promptAction: "save-example", variable: "SEARCH_FOCUS" } }));
  assert.match(browser.container.message.textContent, /prompts\.exampleEmpty/);
  click(browser, eventTarget({ dataset: { promptAction: "export-pack" } }));
  assert.deepEqual(browser.downloads, [{ href: "blob:prompts", download: "startup-tracker-prompts.json" }]);
  assert.deepEqual(browser.revokedUrls, ["blob:prompts"]);
});

test("run actions render the tool instructions and keep run filters with the opened run", async () => {
  const browser = createBrowser();
  await browser.page.load();
  click(browser, eventTarget({ dataset: { preset: "supplier-search" } }));
  click(browser, eventTarget({ dataset: { promptAction: "run-with" } }));
  assert.match(browser.runRequests[0].text, /tracker tools of the "tracker" MCP server/);
  assert.equal(browser.runRequests[0].title, "Supplier search");
  assert.equal(browser.runRequests[0].presetId, "supplier-search");
  assert.deepEqual(JSON.parse(JSON.stringify(browser.runRequests[0].unresolved)), []);

  click(browser, eventTarget({ dataset: { promptView: "runs" } }));
  assert.equal(browser.mountedRuns.at(-1).presetId, "supplier-search");
  browser.page.openRun("run-42");
  assert.deepEqual(JSON.parse(JSON.stringify(browser.mountedRuns.at(-1))), {
    presetId: "supplier-search", openRunId: "run-42", emptyTitle: "prompts.runsEmptyTitle", emptyHint: "prompts.runsEmptyHint",
  });
  await browser.container.dispatch("click", eventTarget({ dataset: { runsScope: "all" } }));
  assert.equal(browser.page.ui.runsScope, "all");
  assert.equal(browser.mountedRuns.at(-1).presetId, "");
  browser.page.deactivate();
  assert.ok(browser.destroyedRuns.length >= 2);

  browser.page.openRun("run-from-other-window", { all: true });
  assert.equal(browser.mountedRuns.at(-1).openRunId, "run-from-other-window");
  assert.equal(browser.mountedRuns.at(-1).presetId, "");
});

test("AI result import checks rows, respects picks and reports invalid input", async () => {
  const browser = createBrowser({ checkImport: (entries) => entries.map((values, index) => ({
    index,
    values,
    section: values.section,
    ok: values.name !== "Invalid",
    problems: values.name === "Invalid" ? ["missing link"] : [],
    warnings: values.name === "Warning" ? ["verify the source"] : [],
    duplicateOf: values.name === "Duplicate" ? { where: "tracker", name: "Existing lead", reason: "link" } : null,
  })) });
  await browser.page.load();
  click(browser, eventTarget({ dataset: { promptAction: "import-results" } }));
  browser.container.importText.value = JSON.stringify({ targets: [
    { name: "Good lead", section: "mk", link: "https://example.com/good" },
    { name: "Invalid", section: "po" },
    { name: "Duplicate", section: "fu" },
    { name: "Warning", section: "mk" },
  ] });
  click(browser, eventTarget({ dataset: { promptAction: "import-check" } }));
  await flush();
  assert.equal(browser.page.ui.importRows.length, 4);
  assert.match(browser.container.panel.innerHTML, /prompt-import-duplicate/);
  assert.match(browser.container.panel.innerHTML, /verify the source/);
  assert.match(browser.container.panel.innerHTML, /missing link/);
  await change(browser, eventTarget({ matches: ["[data-import-row]"], dataset: { importRow: "0" }, checked: false }));
  await change(browser, eventTarget({ matches: ["[data-import-row]"], dataset: { importRow: "0" }, checked: true }));
  click(browser, eventTarget({ dataset: { promptAction: "import-apply" } }));
  await flush();
  assert.deepEqual(browser.importedRows[0].map((row) => row.values.name), ["Good lead", "Warning"]);
  assert.match(browser.container.message.textContent, /prompts\.import\.done/);

  click(browser, eventTarget({ dataset: { promptAction: "import-results" } }));
  browser.container.importText.value = "not json";
  click(browser, eventTarget({ dataset: { promptAction: "import-check" } }));
  await flush();
  assert.equal(browser.page.ui.importRows.length, 0);
  assert.match(browser.container.panel.innerHTML, /role="alert">invalid JSON/);
  click(browser, eventTarget({ dataset: { promptAction: "import-close" } }));
  assert.equal(browser.page.ui.importRows, null);

  browser.page.openImport(JSON.stringify({ targets: [{ name: "Direct import", section: "mk" }] }));
  assert.equal(browser.container.importScrolls, 1);
  assert.equal(browser.page.ui.importRows[0].picked, true);
});

test("prompt pack files merge safely and surface validation errors", async () => {
  const browser = createBrowser();
  await browser.page.load();
  click(browser, eventTarget({ dataset: { promptView: "setup" } }));
  const pack = { format: "startup-tracker-prompts", version: 1, prompts: [{ id: "imported", name: "Imported", body: "Hello." }], presets: [], examples: [] };
  await change(browser, eventTarget({ matches: ["[data-prompt-pack]"], files: [{ text: async () => JSON.stringify(pack) }] }));
  assert.equal(browser.shared.prompts[0].id, "imported");
  assert.match(browser.container.message.textContent, /prompts\.packDone/);

  const replacement = { ...pack, prompts: [{ id: "imported", name: "Updated", body: "Updated." }] };
  await change(browser, eventTarget({ matches: ["[data-prompt-pack]"], files: [{ text: async () => JSON.stringify(replacement) }] }));
  assert.equal(browser.shared.prompts[0].name, "Updated");
  assert.match(browser.confirmations.at(-1).message, /prompts\.packReplace/);

  await change(browser, eventTarget({ matches: ["[data-prompt-pack]"], files: [{ text: async () => "{}" }] }));
  assert.match(browser.container.message.textContent, /prompts\.packFailed/);
  await change(browser, eventTarget({ matches: ["[data-prompt-pack]"], files: [] }));
});

test("failed shipped loading leaves a readable error and tips unavailable", async () => {
  const browser = createBrowser({ fetchError: "offline" });
  browser.page.render();
  await flush();
  assert.match(browser.container.innerHTML, /prompts\.loadFailed: offline/);
  assert.equal(browser.page.tips(), null);
});
