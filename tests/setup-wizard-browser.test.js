"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const LinkTypes = require("../public/js/link-types.js");

const filename = path.join(__dirname, "../public/js/setup-wizard.js");
const source = fs.readFileSync(filename, "utf8");

class FakeNode {
  constructor(document, tagName) {
    this.ownerDocument = document;
    this.tagName = tagName.toUpperCase();
    this.attributes = {};
    this.dataset = {};
    this.childNodes = [];
    this.listeners = new Map();
    this._text = null;
    this._value = undefined;
  }

  set className(value) { this._className = String(value); }
  get className() { return this._className || ""; }
  set textContent(value) { this.childNodes = []; this._text = String(value ?? ""); }
  get textContent() { return this._text ?? this.childNodes.map((child) => child.textContent).join(""); }
  set value(value) { this._value = String(value); }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === "SELECT") {
      const options = [];
      const collect = (node) => node.childNodes.forEach((child) => child.tagName === "OPTION" ? options.push(child) : collect(child));
      collect(this);
      return (options.find((option) => option.selected) || options[0])?.value || "";
    }
    return this.getAttribute("value") || "";
  }
  set checked(value) { this._checked = Boolean(value); }
  get checked() { return this._checked || false; }
  set selected(value) { this._selected = Boolean(value); }
  get selected() { return this._selected || false; }
  set type(value) { this.setAttribute("type", value); }
  get type() { return this.getAttribute("type") || ""; }
  get classList() {
    return {
      contains: (name) => this.className.split(/\s+/).includes(name),
      toggle: (name, force = !this.className.split(/\s+/).includes(name)) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) classes.add(name);
        else classes.delete(name);
        this.className = [...classes].join(" ");
        return force;
      },
    };
  }
  get isConnected() {
    for (let node = this; node; node = node.parentNode) if (node === this.ownerDocument.body) return true;
    return false;
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  append(...children) {
    for (const child of children) this.appendChild(child instanceof FakeNode ? child : this.ownerDocument.createTextNode(child));
  }
  appendChild(child) {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  replaceChildren(...children) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    this._text = null;
    this.append(...children);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
    this.parentNode = null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }

  async click() {
    await this.dispatch("click");
  }
  async dispatch(type, details = {}) {
    const event = { target: this, ...details, preventDefault() { this.defaultPrevented = true; } };
    for (const handler of this.listeners.get(type) || []) await handler(event);
    return event;
  }
  setRangeText(text, start, end, mode) {
    this.value = `${this.value.slice(0, start)}${text}${this.value.slice(end)}`;
    this.selectionStart = this.selectionEnd = mode === "end" ? start + text.length : start;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const selectors = selector.split(",").map((part) => part.trim());
    const matchesSimple = (node, part) => {
      if (part.startsWith(".")) return part.slice(1).split(".").every((name) => node.className.split(/\s+/).includes(name));
      if (part.startsWith("#")) return node.getAttribute("id") === part.slice(1);
      if (part.startsWith("[")) return node.getAttribute(part.slice(1, -1)) !== null;
      return node.tagName === part.toUpperCase();
    };
    const matches = (node, selectorPart) => {
      const parts = selectorPart.split(/\s+/);
      if (!matchesSimple(node, parts.at(-1))) return false;
      let ancestor = node.parentNode;
      for (let index = parts.length - 2; index >= 0; index -= 1) {
        while (ancestor && !matchesSimple(ancestor, parts[index])) ancestor = ancestor.parentNode;
        if (!ancestor) return false;
        ancestor = ancestor.parentNode;
      }
      return true;
    };
    const found = [];
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (selectors.some((part) => matches(child, part))) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeNode(this, "body");
    this.title = "";
  }
  createElement(tag) { return new FakeNode(this, tag); }
  createElementNS(_namespace, tag) { return this.createElement(tag); }
  createTextNode(text) { const node = new FakeNode(this, "#text"); node.textContent = text; return node; }
  querySelector(selector) { return this.body.querySelector(selector); }
}

function browser({ setup = {}, hasBadge = false, hasFavicon = false, taxonomyNodes, templates = [], templateDetails = {}, countries = [], tips = { tips: [] }, themes = ["studio"], startupId = "", importResult } = {}) {
  const document = new FakeDocument();
  const badge = hasBadge ? document.createElement("button") : null;
  if (badge) { badge.setAttribute("id", "finishSetupButton"); document.body.appendChild(badge); }
  const favicon = hasFavicon ? document.createElement("link") : null;
  if (favicon) { favicon.setAttribute("id", "appFavicon"); document.body.appendChild(favicon); }
  const writes = [];
  const appearanceUpdates = [];
  const requests = [];
  let timeZoneListReads = 0;
  const importRequests = [];
  const assignments = [];
  const startups = [];
  const settings = { timeZone: "Europe/Bucharest", dateFormat: "yyyy-MM-dd", appearance: { theme: "studio", mode: "system" }, backups: { automatic: true, intervalHours: 6, keepAutomatic: 20 }, appName: "Startup Tracker" };
  const intl = Object.create(Intl);
  intl.supportedValuesOf = (kind) => kind === "timeZone" ? ["Europe/Bucharest", "UTC"] : [];
  const context = {
    document,
    Node: FakeNode,
    Intl: intl,
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method || "GET", body: options.body });
      if (url === "/api/setup" && options.method === "PUT") return { ok: true, json: async () => ({}) };
      if (url === "/api/setup") return { ok: true, json: async () => ({ setup }) };
      if (url === "/api/company-templates") return { ok: true, json: async () => ({ templates }) };
      if (url.startsWith("/api/company-template/")) {
        const template = templateDetails[url.split("/").at(-1)];
        return template ? { ok: true, json: async () => ({ template }) } : { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
      }
      if (url === "/api/startups" && options.method === "POST") {
        const startup = { id: "startup-1", ...JSON.parse(options.body) };
        startups.push(startup);
        return { ok: true, json: async () => ({ startup }) };
      }
      if (url === "/api/startups") return { ok: true, json: async () => ({ startups }) };
      if (url === "/api/s/startup-1/state") return { ok: true, json: async () => ({ state: { profile: { links: [] } }, revisionMap: { sections: { profile: 4 }, records: {} } }) };
      if (url === "/api/s/startup-1/state/operations") return { ok: true, json: async () => ({}) };
      if (url === "/api/taxonomy") return { ok: true, json: async () => ({ nodes: taxonomyNodes || [{ id: "mk.a", section: "mk", level: "category", parentId: null, name: "A", recommended: true }] }) };
      if (url === "/api/about") return { ok: true, json: async () => ({}) };
      if (url === "/api/import" && options.method === "POST") {
        importRequests.push({ url, method: "POST", body: options.body, contentType: options.headers?.["Content-Type"] || "" });
        return { ok: true, json: async () => importResult || { token: "0123456789abcdef0123456789abcdef", kind: "appBackup", preview: { exportedAt: "2026-11-30T10:00:00.000Z", startupCount: 2, startups: ["One", "Two"], recordCount: 7, mediaFiles: 3, mediaBytes: 120 } } };
      }
      if (/^\/api\/import\/[0-9a-f]{32}\/apply$/.test(url) && options.method === "POST") {
        importRequests.push({ url, method: "POST", body: options.body, contentType: options.headers?.["Content-Type"] || "" });
        return { ok: true, json: async () => ({ imported: { startups: [{ id: "startup-1", name: "One" }], media: { written: 1, bytes: 40 } } }) };
      }
      if (url === "/content/prompts/constraints-tips.json") return { ok: true, json: async () => tips };
      return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
    },
    StartupTrackerApi: {
      startupId,
      urls: { setup: "/api/setup", companyTemplates: "/api/company-templates", companyTemplate: (id) => `/api/company-template/${id}`, startups: "/api/startups", taxonomy: "/api/taxonomy", about: "/api/about", import: "/api/import", importApply: (token) => `/api/import/${token}/apply` },
      startupApiUrl: (id, route) => `/api/s/${id}/${route}`,
      pageUrl: (id) => `/s/${id}/`,
    },
    StartupTrackerI18n: { t: (key) => key, getLocale: () => "en" },
    StartupTrackerSettings: {
      load: async () => settings,
      get: () => settings,
      save: async (patch) => { writes.push(JSON.parse(JSON.stringify(patch))); },
    },
    StartupTrackerDates: {
      DATE_FORMATS: ["yyyy-MM-dd"],
      DATE_FORMAT_KEYS: { "yyyy-MM-dd": "iso" },
      defaultTimeZone: () => "UTC",
      todayIn: () => "2026-11-19",
      formatDateAs: () => "2026-11-19",
    },
    StartupTrackerAppearance: {
      MODES: ["system", "light"],
      THEMES: themes,
      normalizeTaste: (theme) => theme || "studio",
      previewPath: () => "/preview.svg",
      apply: (value) => appearanceUpdates.push(JSON.parse(JSON.stringify(value))),
    },
    StartupTrackerSettingsPanel: {
      timeZoneList: () => { timeZoneListReads += 1; return ["Europe/Bucharest", "UTC"]; },
      countryOptions: () => countries,
      importContentType: (name) => String(name || "").toLowerCase().endsWith(".zip") ? "application/zip" : "application/octet-stream",
    },
    StartupTrackerLinkTypes: LinkTypes,
    StartupTrackerStartups: { reload: async () => {} },
    StartupTrackerIcon: {
      ACCEPT_ATTRIBUTE: "image/png",
      monogramDataUrl: (name) => `data:image/svg+xml,${name}`,
      iconMimeType: () => "image/svg+xml",
      resizeIconFile: async (file) => file.dataUrl || "data:image/png;base64,icon",
    },
    location: { assign: (url) => assignments.push(url), reload() {} },
  };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename });
  return { document, badge, favicon, writes, appearanceUpdates, requests, importRequests, assignments, startups, timeZoneListReads: () => timeZoneListReads, Wizard: context.StartupTrackerSetupWizard, context };
}

function find(node, predicate) {
  const pending = [...node.childNodes];
  while (pending.length) {
    const current = pending.shift();
    if (predicate(current)) return current;
    pending.unshift(...current.childNodes);
  }
  return null;
}

function findAll(node, predicate) {
  const found = [];
  const pending = [...node.childNodes];
  while (pending.length) {
    const current = pending.shift();
    if (predicate(current)) found.push(current);
    pending.unshift(...current.childNodes);
  }
  return found;
}

function errorMessage(dialog) {
  return find(dialog, (node) => node.tagName === "P" && node.className.split(/\s+/).includes("setup-error"));
}

function nextButton(dialog) {
  return find(dialog, (node) => node.tagName === "BUTTON" && node.className.split(/\s+/).includes("primary-button"));
}

function skipButton(dialog) {
  return find(dialog, (node) => node.tagName === "BUTTON" && node.textContent === "setup.skip");
}

test("the setup wizard validates and saves the basics before asking for a startup name", async () => {
  const { document, writes, appearanceUpdates, Wizard } = browser({ themes: ["studio", "contrast"] });
  await Wizard.open({ step: "welcome" });
  const dialog = document.querySelector("#setupWizard");

  assert.equal(find(dialog, (node) => node.getAttribute("id") === "setupWizardTitle").textContent, "setup.welcome.title");
  await nextButton(dialog).click();
  assert.equal(dialog.querySelector(".setup-progress").getAttribute("aria-valuenow"), "10");
  const themeInputs = findAll(dialog, (node) => node.tagName === "INPUT" && node.type === "radio");
  await themeInputs[1].dispatch("change");
  const mode = findAll(dialog, (node) => node.tagName === "SELECT").find((select) => select.value === "system");
  mode.value = "light";
  await mode.dispatch("change");
  themeInputs[1].checked = true;
  await themeInputs[1].dispatch("change");
  assert.deepEqual(appearanceUpdates, [{ mode: "light", theme: "studio" }, { mode: "light", theme: "contrast" }]);

  let timeZone = find(dialog, (node) => node.tagName === "INPUT" && node.type === "search");
  timeZone.value = "Mars/Olympus";
  await nextButton(dialog).click();
  assert.equal(errorMessage(dialog).textContent, "setup.basics.badZone");
  assert.equal(dialog.querySelector(".setup-progress").getAttribute("aria-valuenow"), "10", "invalid input keeps the user on Basics");

  timeZone = find(dialog, (node) => node.tagName === "INPUT" && node.type === "search");
  timeZone.value = "UTC";
  await nextButton(dialog).click();
  assert.deepEqual(writes[0], {
    timeZone: "UTC",
    dateFormat: "yyyy-MM-dd",
    appearance: { theme: "contrast", mode: "light" },
    language: "en",
  });
  assert.equal(find(dialog, (node) => node.getAttribute("id") === "setupWizardTitle").textContent, "setup.startup.title");

  await nextButton(dialog).click();
  assert.equal(errorMessage(dialog).textContent, "setup.required.name");
  assert.equal(dialog.querySelector(".setup-progress").getAttribute("aria-valuenow"), "20", "a missing required name keeps the user on the startup step");
});

test("setup Basics reuses the shared time zone helper when revisited", async () => {
  const { document, timeZoneListReads, Wizard } = browser();
  await Wizard.open({ step: "basics" });
  const dialog = document.querySelector("#setupWizard");

  await nextButton(dialog).click();
  await find(dialog, (node) => node.className.includes("setup-footer")).querySelector(".secondary-button").click();

  assert.equal(timeZoneListReads(), 2, "each Basics render uses Settings' shared list helper");
  assert.ok(find(dialog, (node) => node.tagName === "DATALIST" && node.querySelectorAll("option").length === 2));
});

test("auto-open reuses the setup state already read for the sidebar badge", async () => {
  const { document, badge, requests, Wizard } = browser({
    setup: { needsSetup: true, open: true, step: "welcome" },
    hasBadge: true,
  });
  await Wizard.watchBadge();

  assert.equal(badge.hidden, false);
  assert.ok(document.querySelector("#setupWizard"));
  assert.equal(requests.filter((request) => request.url === "/api/setup" && request.method === "GET").length, 1);
});

test("a setup step that finishes loading after close does not render into the detached dialog", async () => {
  const { document, Wizard, context } = browser();
  const originalFetch = context.fetch;
  let requestStarted;
  const started = new Promise((resolve) => { requestStarted = resolve; });
  let releaseRequest;
  const gate = new Promise((resolve) => { releaseRequest = resolve; });
  context.fetch = async (url, options) => {
    if (url === "/api/company-templates") {
      requestStarted();
      await gate;
    }
    return originalFetch(url, options);
  };

  const opening = Wizard.open({ mode: "add", step: "startup" });
  await started;
  const dialog = document.querySelector("#setupWizard");
  dialog.close();
  dialog.remove();
  releaseRequest();
  await opening;

  assert.equal(dialog.querySelector(".setup-shell"), null);
});

test("full setup creates a startup, saves recommended tracking, skips optional steps and finishes on that startup", async () => {
  const { document, requests, assignments, startups, Wizard } = browser();
  const finished = [];
  await Wizard.open({ onFinish: (id) => finished.push(id) });
  const dialog = document.querySelector("#setupWizard");

  await nextButton(dialog).click();
  find(dialog, (node) => node.tagName === "INPUT" && node.type === "search").value = "UTC";
  await nextButton(dialog).click();
  const name = find(dialog, (node) => node.tagName === "INPUT" && node.type === "text");
  name.value = "Example startup";
  await nextButton(dialog).click();
  assert.equal(startups[0].name, "Example startup");

  const skippedSteps = ["links", "context", "track-mk", "track-po", "track-fu", "agents", "backups"];
  const followingSteps = ["context", "track-mk", "track-po", "track-fu", "agents", "backups", "done"];
  const titleFor = (step) => step.startsWith("track-") ? `setup.track.title.${step.slice(6)}` : `setup.${step}.title`;
  for (let index = 0; index < skippedSteps.length; index += 1) {
    assert.equal(find(dialog, (node) => node.getAttribute("id") === "setupWizardTitle").textContent, titleFor(skippedSteps[index]));
    const skip = skipButton(dialog);
    assert.ok(skip, `${skippedSteps[index]} offers Skip`);
    await skip.click();
    assert.equal(find(dialog, (node) => node.getAttribute("id") === "setupWizardTitle").textContent, titleFor(followingSteps[index]));
  }

  const writes = requests.filter((request) => request.url === "/api/s/startup-1/state/operations");
  assert.deepEqual(JSON.parse(writes[0].body).operations.map((operation) => operation.section), ["profile", "companyProfile"]);
  for (const write of writes.slice(1)) {
    assert.equal(JSON.parse(write.body).operations[0].section, "enabledTaxonomy");
    assert.deepEqual(JSON.parse(write.body).operations[0].value.enabled, ["mk.a"]);
  }
  assert.equal(writes.length, 4, "the three tracking sections save their recommended selection on Skip");

  await find(dialog, (node) => node.tagName === "BUTTON" && node.textContent === "setup.done.open").click();
  assert.deepEqual(finished, ["startup-1"]);
  assert.deepEqual(assignments, ["/s/startup-1/"]);
  assert.equal(document.querySelector("#setupWizard"), null, "finishing removes the dialog");
  const setupWrites = requests.filter((request) => request.url === "/api/setup" && request.method === "PUT").map((request) => JSON.parse(request.body));
  assert.ok(setupWrites.some((patch) => patch.skipped?.includes("track-po")), "skipped steps are remembered");
  assert.ok(setupWrites.some((patch) => patch.completed === true), "the final step marks full setup complete");
});

test("the welcome step imports a general backup, marks the setup finished and leaves for the tracker", async () => {
  const { document, requests, assignments, importRequests, Wizard } = browser({
    importResult: {
      token: "0123456789abcdef0123456789abcdef",
      kind: "appBackup",
      preview: { exportedAt: "2026-11-30T10:00:00.000Z", startupCount: 2, startups: ["One", "Two"], recordCount: 7, mediaFiles: 3, mediaBytes: 120 },
    },
  });
  await Wizard.open({ step: "welcome" });
  const dialog = document.querySelector("#setupWizard");
  const fileInput = find(dialog, (node) => node.tagName === "INPUT" && node.type === "file");
  assert.ok(fileInput, "the welcome step offers a backup file");
  fileInput.files = [{ name: "everything.zip", type: "application/zip" }];
  await fileInput.dispatch("change");

  assert.equal(importRequests.length, 1);
  assert.equal(importRequests[0].contentType, "application/zip");
  const card = find(dialog, (node) => node.className.includes("setup-import-card"));
  assert.ok(card);
  assert.match(card.textContent, /setup\.welcome\.importAppSummary/);
  assert.match(card.textContent, /setup\.welcome\.importMedia/);

  const restore = find(card, (node) => node.tagName === "BUTTON" && node.textContent === "setup.welcome.importRestore");
  await restore.click();
  assert.equal(importRequests.length, 2);
  assert.deepEqual(JSON.parse(importRequests[1].body), { mode: "database" });
  assert.deepEqual(assignments, ["/"]);
  assert.equal(document.querySelector("#setupWizard"), null, "the setup closes after the full restore");
  const setupWrites = requests.filter((request) => request.url === "/api/setup" && request.method === "PUT").map((request) => JSON.parse(request.body));
  assert.ok(setupWrites.some((patch) => patch.open === false && patch.completed === true), "the imported state is marked as set up");
});

test("the welcome step refuses a startup export as a general backup", async () => {
  const { document, importRequests, assignments, Wizard } = browser({
    importResult: { token: "0123456789abcdef0123456789abcdef", kind: "export", preview: { startups: [{ id: "one-0000", name: "One" }] } },
  });
  await Wizard.open({ step: "welcome" });
  const dialog = document.querySelector("#setupWizard");
  const fileInput = find(dialog, (node) => node.tagName === "INPUT" && node.type === "file");
  fileInput.files = [{ name: "startup.zip", type: "application/zip" }];
  await fileInput.dispatch("change");
  assert.equal(importRequests.length, 1);
  assert.equal(find(dialog, (node) => node.className.includes("setup-import-card")), null);
  assert.equal(find(dialog, (node) => node.className === "setup-hint" && node.textContent === "setup.welcome.importWrongFile")?.textContent, "setup.welcome.importWrongFile");
  assert.deepEqual(assignments, []);
});

test("Add startup edits links and context, filters tracking, saves a branch choice and finishes without setup progress", async () => {
  const nodes = [
    { id: "mk.a", section: "mk", level: "category", parentId: null, name: "Alpha", description: "First", recommended: true },
    { id: "mk.a.one", section: "mk", level: "subcategory", parentId: "mk.a", name: "Alpha child" },
    { id: "mk.b", section: "mk", level: "category", parentId: null, name: "Beta" },
    { id: "po.a", section: "po", level: "category", parentId: null, name: "Program" },
    { id: "fu.a", section: "fu", level: "category", parentId: null, name: "Funding" },
  ];
  const { document, favicon, requests, assignments, startups, Wizard } = browser({
    hasFavicon: true,
    countries: [{ code: "DE", name: "Germany" }],
    templates: [
      { id: "generic", country: "", nameEnglish: "Generic", entityType: "Other" },
      { id: "de-gmbh", country: "DE", countryName: "Germany", nameEnglish: "GmbH", entityType: { en: "GmbH" } },
    ],
    templateDetails: { "de-gmbh": { id: "de-gmbh", currency: "EUR", entityType: "GmbH", subdivision: { label: "State", options: [{ code: "BE", name: "Berlin" }] } } },
    tips: { privacyNote: "Private", tips: [{ topic: "Founders", why: "Add context", starter: "Two founders." }] },
    taxonomyNodes: nodes,
  });
  const finished = [];
  await Wizard.open({ mode: "add", onFinish: (id) => finished.push(id) });
  const dialog = document.querySelector("#setupWizard");
  assert.equal(find(dialog, (node) => node.getAttribute("id") === "setupWizardTitle").textContent, "setup.startup.addTitle", find(dialog, (node) => node.className === "setup-intro")?.textContent);

  const selects = findAll(dialog, (node) => node.tagName === "SELECT");
  const country = selects[0];
  const template = selects[1];
  country.value = "DE";
  await country.dispatch("change");
  const currency = find(dialog, (node) => node.tagName === "INPUT" && node.getAttribute("placeholder") === "EUR");
  assert.equal(currency.value, "EUR", "the country suggests its currency");
  template.value = "de-gmbh";
  await template.dispatch("change");
  assert.equal(find(dialog, (node) => node.className.includes("setup-field") && node.textContent.includes("State")).hidden, false);
  const subdivision = findAll(dialog, (node) => node.tagName === "SELECT")[2];
  subdivision.value = "BE";

  const name = find(dialog, (node) => node.tagName === "INPUT" && node.type === "text");
  name.value = "Example startup";
  await name.dispatch("input");
  assert.equal(favicon.href, "data:image/svg+xml,Example startup");
  const icon = find(dialog, (node) => node.tagName === "INPUT" && node.type === "file");
  icon.files = [{ dataUrl: "data:image/png;base64,custom" }];
  await icon.dispatch("change");
  assert.equal(document.title, "startups.pageTitle");
  assert.equal(favicon.href, "data:image/png;base64,custom");
  await nextButton(dialog).click();
  assert.deepEqual(startups.map(({ name, icon }) => ({ name, icon })), [{ name: "Example startup", icon: "data:image/png;base64,custom" }]);
  const startupOperations = requests.filter((request) => request.url === "/api/s/startup-1/state/operations").map((request) => JSON.parse(request.body).operations);
  assert.equal(startupOperations[0][1].value.templateId, "de-gmbh");
  assert.equal(startupOperations[0][1].value.subdivision, "BE");

  await find(dialog, (node) => node.tagName === "BUTTON" && node.textContent === "setup.links.add").click();
  let newUrl = find(dialog, (node) => node.tagName === "INPUT" && node.getAttribute("placeholder") === "setup.links.pastePlaceholder");
  await newUrl.dispatch("keydown", { key: "Enter" });
  assert.equal(dialog.querySelectorAll(".setup-link").length, 0, "Enter with an empty address adds nothing");
  newUrl.value = "https://github.com/example";
  await newUrl.dispatch("input");
  assert.equal(dialog.querySelector(".setup-link-add select").value, "github");
  await newUrl.dispatch("keydown", { key: "Enter" });

  await find(dialog, (node) => node.tagName === "BUTTON" && node.textContent === "setup.links.add").click();
  newUrl = find(dialog, (node) => node.tagName === "INPUT" && node.getAttribute("placeholder") === "setup.links.pastePlaceholder");
  newUrl.value = "https://linkedin.com/company/example";
  await newUrl.dispatch("input");
  await newUrl.dispatch("keydown", { key: "Enter" });
  let rows = dialog.querySelectorAll(".setup-link");
  await findAll(rows[1], (node) => node.tagName === "BUTTON" && node.getAttribute("aria-label") === "setup.links.up")[0].click();
  rows = dialog.querySelectorAll(".setup-link");
  let type = find(rows[0], (node) => node.tagName === "SELECT");
  type.value = "website";
  await type.dispatch("change");
  rows = dialog.querySelectorAll(".setup-link");
  const firstUrl = find(rows[0], (node) => node.tagName === "INPUT" && node.type === "url");
  firstUrl.value = "https://linkedin.com/company/example";
  await firstUrl.dispatch("change");
  rows = dialog.querySelectorAll(".setup-link");
  await findAll(rows[0], (node) => node.tagName === "BUTTON" && node.getAttribute("aria-label") === "setup.links.remove")[0].click();
  assert.equal(dialog.querySelectorAll(".setup-link").length, 1, "removing a link redraws the list");
  await nextButton(dialog).click();
  const savedLinks = requests.filter((request) => request.url === "/api/s/startup-1/state/operations").map((request) => JSON.parse(request.body).operations).find((operations) => operations[0].section === "profile" && operations[0].value.links);
  assert.deepEqual(savedLinks[0].value.links.map(({ type, url }) => ({ type, url })), [{ type: "github", url: "https://github.com/example" }]);

  const context = find(dialog, (node) => node.tagName === "TEXTAREA");
  const tip = find(dialog, (node) => node.tagName === "BUTTON" && node.textContent === "Founders");
  await tip.click();
  assert.equal(context.value, "Two founders.");
  context.value = "  Company facts  ";
  await context.dispatch("input");
  await nextButton(dialog).click();
  const savedContext = requests.filter((request) => request.url === "/api/s/startup-1/state/operations").map((request) => JSON.parse(request.body).operations).find((operations) => operations[0].section === "profile" && Object.hasOwn(operations[0].value, "aiContext"));
  assert.equal(savedContext[0].value.aiContext, "Company facts");

  const search = find(dialog, (node) => node.tagName === "INPUT" && node.type === "search");
  search.value = "beta";
  await search.dispatch("input");
  assert.deepEqual(dialog.querySelectorAll(".setup-node").map((node) => node.textContent.match(/Alpha|Beta/)?.[0]), ["Beta"]);
  search.value = "";
  await search.dispatch("input");
  await find(dialog, (node) => node.tagName === "BUTTON" && node.textContent === "setup.track.everything").click();
  const alpha = find(dialog, (node) => node.tagName === "LI" && node.className.includes("setup-node-category") && node.textContent.includes("Alpha"));
  const alphaBox = find(alpha, (node) => node.tagName === "INPUT" && node.type === "checkbox");
  alphaBox.checked = false;
  await alphaBox.dispatch("change");
  await nextButton(dialog).click();
  const enabled = requests.filter((request) => request.url === "/api/s/startup-1/state/operations").map((request) => JSON.parse(request.body).operations).findLast((operations) => operations[0].section === "enabledTaxonomy");
  assert.deepEqual(enabled[0].value.enabled, ["mk.b"], "unchecking a category clears its children while keeping other picks");

  await skipButton(dialog).click();
  await skipButton(dialog).click();
  assert.equal(find(dialog, (node) => node.getAttribute("id") === "setupWizardTitle").textContent, "setup.done.title");
  await dialog.querySelector(".setup-footer .primary-button").click();
  assert.deepEqual(finished, ["startup-1"]);
  assert.deepEqual(assignments, ["/s/startup-1/"]);
  assert.equal(requests.some((request) => request.url === "/api/setup" && request.method === "PUT"), false, "Add startup does not alter full-setup progress");
});
