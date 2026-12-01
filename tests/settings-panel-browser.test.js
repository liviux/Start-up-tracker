"use strict";

// Exercise Settings panel navigation and controls through settings.js's browser entry point.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Dates = require("../public/js/dates.js");
const Icon = require("../public/js/startup-icon.js");
const LinkTypes = require("../public/js/link-types.js");
const Recycle = require("../public/js/recycle.js");
const Sections = require("../public/js/sections.js");
const Statuses = require("../public/js/status-model.js");
const SettingsStore = require("../public/js/settings-store.js");

const filename = path.resolve(__dirname, "../public/js/settings.js");

class TextNode {
  constructor(value) { this.textContent = String(value); this.parentElement = null; }
  replaceWith(value) {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index >= 0) this.parentElement.replaceChildren(...siblings.slice(0, index), String(value), ...siblings.slice(index + 1));
  }
}

class Element {
  constructor(tagName) {
    this.tagName = tagName.toLowerCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.dataset = {};
    this.listeners = new Map();
    this.className = "";
    this.value = "";
    this.type = "";
    this.maxLength = 0;
    this.autocomplete = "";
    this.max = "";
    this.min = "";
    this.step = "";
    this.rows = 0;
    this.inputMode = "";
    this.placeholder = "";
    this.accept = "";
    this.autocomplete = "";
    this.name = "";
    this.checked = false;
    this.disabled = false;
    this.open = false;
    this.hidden = false;
    this.href = "";
    this.download = "";
    this._text = "";
    this.ownerDocument = null;
    this.classList = {
      add: (name) => { if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); },
      remove: (name) => { this.className = this.className.split(/\s+/).filter((value) => value && value !== name).join(" "); },
      contains: (name) => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        const enabled = force === undefined ? !this.classList.contains(name) : Boolean(force);
        this.classList[enabled ? "add" : "remove"](name);
        return enabled;
      },
    };
  }

  get textContent() { return this._text + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this._text = String(value ?? ""); }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children.at(-1) || null; }

  append(...children) {
    for (const value of children.flat(Infinity)) {
      if (value == null || value === false) continue;
      const child = value instanceof Element || value instanceof TextNode ? value : new TextNode(value);
      child.parentElement = this;
      if (child instanceof Element) {
        child.ownerDocument = this.ownerDocument;
        if (this.tagName === "select" && child.tagName === "option" && !this.value) this.value = child.value;
      }
      this.children.push(child);
    }
  }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this._text = "";
    this.append(...children);
  }
  replaceWith(replacement) {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index >= 0) this.parentElement.replaceChildren(...siblings.slice(0, index), replacement, ...siblings.slice(index + 1));
  }
  addEventListener(type, listener) { (this.listeners.get(type) || this.listeners.set(type, []).get(type)).push(listener); }
  async dispatch(type, properties = {}) {
    const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...properties };
    await Promise.all((this.listeners.get(type) || []).map((listener) => listener(event)));
    return event;
  }
  dispatchSync(type, properties = {}) {
    const event = { type, target: this, preventDefault() {}, ...properties };
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
  dispatchEvent(event) { this.dispatchSync(event.type, event); return true; }
  click() { return this.dispatch("click"); }
  focus() { this.ownerDocument.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchSync("close"); }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name === "value") this.value = String(value);
    if (name === "type") this.type = String(value);
    if (name === "hidden") this.hidden = true;
    if (name === "aria-expanded") this.ariaExpanded = String(value);
    if (name === "aria-current") this.ariaCurrent = String(value);
    if (name in this) this[name] = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }

  matches(selector) {
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const attribute = selector.match(/^\[([^\]=]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
    if (attribute) {
      const [, name, value] = attribute;
      const actual = this.attributes[name] ?? (name.startsWith("data-") ? this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] : undefined);
      return actual !== undefined && (value === undefined || String(actual) === value);
    }
    const tag = selector.match(/^([a-z]+)(?::last-child)?$/i);
    return tag ? this.tagName === tag[1].toLowerCase() : false;
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches?.(selector)) return node; return null; }
  querySelectorAll(selector) {
    return selector.split(",").flatMap((part) => descendants(this).filter((node) => node.matches(part.trim())));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}

function descendants(parent) {
  return parent.children.flatMap((child) => child instanceof Element ? [child, ...descendants(child)] : []);
}

function makeBrowser({
  failSettings = false,
  failStartupPatch = false,
  storedSection = "",
  confirm = true,
  failStatuses = false,
  failBackup = false,
  failAboutVerify = false,
  failStartupDelete = false,
  failStartupCreate = false,
  resizeIconFile,
} = {}) {
  const document = { activeElement: null };
  document.createElement = (tag) => { const element = new Element(tag); element.ownerDocument = document; return element; };
  document.createElementNS = (_namespace, tag) => document.createElement(tag);
  const button = document.createElement("button");
  button.id = "settingsButton";
  const panel = document.createElement("dialog");
  panel.id = "settingsPanel";
  const nav = document.createElement("nav");
  nav.id = "settingsNav";
  const content = document.createElement("main");
  content.id = "settingsContent";
  const close = document.createElement("button");
  close.id = "settingsClose";
  const appName = document.createElement("span");
  appName.setAttribute("data-app-name", "");
  document.querySelector = (selector) => ({ "#settingsButton": button, "#settingsPanel": panel, "#settingsNav": nav, "#settingsContent": content, "#settingsClose": close }[selector] || null);
  document.querySelectorAll = (selector) => selector === "[data-app-name]" ? [appName] : [];

  const memory = new Map();
  if (storedSection) memory.set("startup-tracker:settings-section", storedSection);
  const localStorage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, String(value)) };
  const startup = { id: "northwind-1", name: "Northwind Robotics", icon: "" };
  let startupRecords = [
    { ...startup, createdAt: "2026-01-05T12:00:00.000Z", recordCount: 12, mediaBytes: 2048 },
    { id: "northwind-2", name: "Second Startup", icon: "", createdAt: "2026-02-06T12:00:00.000Z", recordCount: 3, mediaBytes: 1024 },
    { id: "northwind-old", name: "Archived Startup", icon: "", archived: true, createdAt: "2025-12-01T12:00:00.000Z", recordCount: 0, mediaBytes: 0 },
  ];
  let profile = { oneLiner: "Robots for warehouses", industry: "Robotics", maxNewTargetsPerDay: 6, links: [] };
  const savedProfiles = [];
  const startupPatches = [];
  const startupCreates = [];
  const startupDeletes = [];
  const settingPatches = [];
  const appearanceChanges = [];
  const statusRequests = [];
  const statusApplies = [];
  const backupRequests = [];
  const recycleActions = [];
  const aboutRequests = [];
  const confirmations = [];
  const clipboardWrites = [];
  const locationActions = [];
  let preparedToLeave = 0;
  let confirmResult = confirm;
  let statusFailure = failStatuses;
  let backupFailure = failBackup;
  let aboutVerifyFailure = failAboutVerify;
  let startupDeleteFailure = failStartupDelete;
  let startupCreateFailure = failStartupCreate;
  let startupReloads = 0;
  let statusConfig = {
    groups: [{ id: "planned", label: "Planned", description: "Before work starts." }, { id: "in_progress", label: "In progress", description: "Work is under way." }],
    statuses: [
      { id: "new", group: "planned", label: "New", description: "", custom: false },
      { id: "waiting", group: "planned", label: "Waiting", description: "", custom: true },
      { id: "working", group: "in_progress", label: "Working", description: "", custom: true },
    ],
    campaignStatuses: [{ id: "planned", label: "Planned", description: "" }, { id: "active", label: "Active", description: "" }],
  };
  Statuses.setConfig(statusConfig);
  let backups = [{ id: "backup-1", kind: "pinned", createdAt: "2026-10-18T10:00:00.000Z", complete: true, databaseBytes: 2048, mediaBytes: 1024, mediaFiles: 1, counts: { items: 2 } }];
  const backupCompare = {
    sections: [{ section: "items", current: 2, backup: 3, added: 1, removed: 0, changed: 0 }],
    records: [{ section: "items", id: "old-target", change: "added", title: "Old target" }, { section: "items", id: "gone", change: "removed", title: "Removed target" }],
  };
  let binGroups = [{ group: "mk", records: [{ section: "items", id: "deleted-1", title: "Old lead", deletedAt: "2026-10-17T08:00:00.000Z" }] }];
  const windowListeners = new Map();
  const savedSettings = structuredClone(SettingsStore.DEFAULTS);
  const settingsListeners = [];
  let settingsFailure = failSettings;
  let profileFailure = failSettings;
  const Settings = {
    DEFAULTS: SettingsStore.DEFAULTS,
    get: () => savedSettings,
    effectiveTimeZone: (settings, browserZone) => settings.timeZone || browserZone,
    async save(patch) {
      if (settingsFailure) throw new Error("settings write refused");
      settingPatches.push(structuredClone(patch));
      const previous = structuredClone(savedSettings);
      for (const [key, value] of Object.entries(patch)) savedSettings[key] = value && typeof value === "object" ? { ...savedSettings[key], ...value } : value;
      settingsListeners.forEach((listener) => listener(savedSettings, previous));
      return savedSettings;
    },
    subscribe: (listener) => settingsListeners.push(listener),
    async load() { return savedSettings; },
  };
  const appearance = { mode: "system", theme: "studio" };
  const Appearance = {
    THEMES: ["studio", "ledger"],
    THEME_CREDITS: {},
    get: () => appearance,
    previewPath: (theme) => `/themes/${theme}.jpg`,
    apply(next) { Object.assign(appearance, next); appearanceChanges.push({ ...next }); },
  };
  const urls = {
    startup: (id) => `/api/startups/${id}`,
    startups: "/api/startups",
    startupsWithCounts: "/api/startups/with-counts",
    statuses: "/api/statuses",
    statusDelete: (kind, id) => `/api/statuses/${kind}/${id}/delete`,
    backups: "/api/backups",
    backupsFor: (id) => `/api/backups?startupId=${id}`,
    backup: (id) => `/api/backups/${id}`,
    backupVerify: (id) => `/api/backups/${id}/verify`,
    backupCompare: (id, startupId) => `/api/backups/${id}/compare?startupId=${startupId}`,
    backupRestore: (id) => `/api/backups/${id}/restore`,
    backupDownload: (id) => `/api/backups/${id}/download`,
    exportStartup: (id, kind, options = {}) => `/api/startups/${id}/export.${kind}${options.includeSensitive ? "?includeSensitive=1" : ""}`,
    exportAll: (kind, _startupId, options = {}) => kind === "app" ? "/api/export?format=app" : `/api/export.${kind}${options.includeSensitive ? "?includeSensitive=1" : ""}`,
    appBackup: "/api/export?format=app",
    about: "/api/about",
    aboutVerify: "/api/about/verify",
    aboutUpdate: "/api/about/update",
    import: "/api/import",
    importApply: (token) => `/api/import/${token}/apply`,
  };
  const Api = { hasStartup: true, startupId: startup.id, urls, globalStorageKey: (key) => `startup-tracker:${key}`, pageUrl: (id) => `/s/${id}/` };
  const sandbox = {
    module: { exports: {} },
    document,
    Node: Element,
    localStorage,
    location: { assign: (url) => locationActions.push(["assign", url]), reload: () => locationActions.push(["reload"]) },
    navigator: { clipboard: { writeText: async (text) => clipboardWrites.push(text) } },
    CustomEvent: class { constructor(type) { this.type = type; } },
    addEventListener: (type, listener) => (windowListeners.get(type) || windowListeners.set(type, []).get(type)).push(listener),
    StartupTrackerApi: Api,
    StartupTrackerI18n: { ready: Promise.resolve(), t: (key, params) => params ? `${key}: ${Object.values(params).join(" ")}` : key, has: () => false, getLocale: () => "en", formatNumber: (value) => String(value) },
    StartupTrackerDates: Dates,
    StartupTrackerSettings: Settings,
    StartupTrackerAppearance: Appearance,
    StartupTrackerIcon: resizeIconFile ? { ...Icon, resizeIconFile } : Icon,
    StartupTrackerLinkTypes: LinkTypes,
    StartupTrackerRecycle: Recycle,
    StartupTrackerStatuses: Statuses,
    StartupTrackerSections: Sections,
    StartupTrackerPage: {
      getProfile: () => profile,
      saveProfile(value) {
        if (profileFailure) throw new Error("profile save refused");
        profile = structuredClone(value);
        savedProfiles.push(profile);
      },
      async prepareToLeave() { preparedToLeave += 1; },
      applyStatusList(config, options) { statusApplies.push({ config, options }); },
      getRecycleBin: () => binGroups,
      restoreFromBin(section, id) { recycleActions.push(["restore", section, id]); },
      deleteFromBin(section, id) { recycleActions.push(["delete", section, id]); },
      emptyBin() { recycleActions.push(["empty"]); binGroups = []; },
    },
    StartupTrackerStartups: { current: () => startup, async reload() { startupReloads += 1; } },
    StartupTrackerDialog: { confirm: async (message, options) => { confirmations.push({ message, options }); return confirmResult; } },
    fetch: async (url, options = {}) => {
      const response = (payload, ok = true, status = 200) => ({ ok, status, json: async () => payload });
      if (url === "/content/prompts/constraints-tips.json") return { ok: true, json: async () => ({ targetLength: 1000, softMinLength: 400, softMaxLength: 2500, tips: [{ topic: "Budget", starter: "Budget paragraph", why: "It gives a useful scale" }] }) };
      if (url === urls.startupsWithCounts && !options.method) return response({ startups: structuredClone(startupRecords) });
      if (url === urls.startups && options.method === "POST") {
        const body = JSON.parse(options.body);
        startupCreates.push(body);
        if (startupCreateFailure) return response({ message: "startup create refused" }, false, 503);
        const created = { id: `northwind-${startupRecords.length + 1}`, name: body.name, icon: "", createdAt: "2026-03-07T12:00:00.000Z", recordCount: 0, mediaBytes: 0 };
        startupRecords = [...startupRecords, created];
        return response({ startup: created });
      }
      const startupMatch = url.match(/^\/api\/startups\/([^/]+)$/);
      if (startupMatch && options.method === "PATCH") {
        if (failStartupPatch) return { ok: false, status: 503, json: async () => ({ message: "startup write refused" }) };
        const body = JSON.parse(options.body);
        startupPatches.push(body);
        const target = startupMatch[1] === startup.id ? startup : startupRecords.find((entry) => entry.id === startupMatch[1]);
        Object.assign(target, body);
        Object.assign(startupRecords.find((entry) => entry.id === startupMatch[1]), body);
        return { ok: true, status: 200, json: async () => ({ startup: target }) };
      }
      if (startupMatch && options.method === "DELETE") {
        startupDeletes.push(startupMatch[1]);
        if (startupDeleteFailure) return response({ message: "startup delete refused" }, false, 503);
        startupRecords = startupRecords.filter((entry) => entry.id !== startupMatch[1]);
        return response({ deleted: true });
      }
      if (url === urls.statuses && !options.method) return response({ statuses: statusConfig });
      if (url === urls.statuses && options.method === "PUT") {
        const body = JSON.parse(options.body);
        statusRequests.push([url, options.method, body]);
        if (statusFailure) return response({ message: "status write refused" }, false, 503);
        statusConfig = body.statuses;
        return response({ statuses: statusConfig });
      }
      const statusDelete = url.match(/^\/api\/statuses\/(status|campaign)\/([^/]+)\/delete$/);
      if (statusDelete && options.method === "POST") {
        const body = JSON.parse(options.body);
        statusRequests.push([url, options.method, body]);
        const key = statusDelete[1] === "campaign" ? "campaignStatuses" : "statuses";
        statusConfig = { ...statusConfig, [key]: statusConfig[key].filter((entry) => entry.id !== statusDelete[2]) };
        return response({ statuses: statusConfig, moved: 2 });
      }
      if (url === urls.backupsFor(startup.id) && !options.method) return response({ backups });
      if (url === urls.backups && options.method === "POST") {
        const body = JSON.parse(options.body);
        backupRequests.push([url, options.method, body]);
        if (backupFailure) return response({ message: "backup write refused" }, false, 503);
        backups = [...backups, { id: "backup-new", kind: "pinned", createdAt: "2026-10-19T10:00:00.000Z", complete: true, databaseBytes: 1024, mediaBytes: 0, mediaFiles: 0, counts: {} }];
        return response({ skipped: false });
      }
      const backupId = url.match(/^\/api\/backups\/([^/?]+)/)?.[1];
      if (backupId && url === urls.backupVerify(backupId) && options.method === "POST") return response({ verified: true, problems: [] });
      if (backupId && url === urls.backupCompare(backupId, startup.id) && !options.method) return response(backupCompare);
      if (backupId && url === urls.backup(backupId) && options.method === "DELETE") {
        backupRequests.push([url, options.method]);
        backups = backups.filter((backup) => backup.id !== backupId);
        return response({ removed: true });
      }
      if (backupId && url === urls.backupRestore(backupId) && options.method === "POST") {
        backupRequests.push([url, options.method, JSON.parse(options.body)]);
        return response({ restored: { scope: JSON.parse(options.body).scope } });
      }
      if (url === urls.import && options.method === "POST") {
        return response({
          token: "0123456789abcdef0123456789abcdef",
          kind: "appBackup",
          preview: { exportedAt: "2026-11-30T10:00:00.000Z", startupCount: 2, startups: ["Northwind Robotics", "Second Startup"], recordCount: 7, mediaFiles: 2, mediaBytes: 2048 },
        });
      }
      if (/^\/api\/import\/[0-9a-f]{32}\/apply$/.test(url) && options.method === "POST") {
        return response({ imported: { mode: "database", safetyBackup: "backup-1", startups: [{ id: startup.id, name: startup.name }], media: { written: 2, bytes: 2048 } } });
      }
      if (url === urls.about && !options.method) return response({ version: "1.2.1", dataFolder: "/data", databasePath: "/data/tracker.sqlite", mediaDir: "/data/media", backupDir: "/data/backups", port: 57323, schemaVersion: 4, databaseBytes: 2048, integrity: { checkedAt: "", ok: false, problems: [] } });
      if (url === urls.aboutVerify && options.method === "POST") {
        aboutRequests.push([url, options.method, JSON.parse(options.body)]);
        if (aboutVerifyFailure) return response({ message: "integrity check failed" }, false, 503);
        return response({ version: "1.2.1", dataFolder: "/data", databasePath: "/data/tracker.sqlite", mediaDir: "/data/media", backupDir: "/data/backups", port: 57323, schemaVersion: 4, databaseBytes: 2048, integrity: { checkedAt: "2026-10-19T10:00:00.000Z", ok: true, problems: [] } });
      }
      if (url === urls.aboutUpdate) {
        aboutRequests.push([url, options.method || "GET"]);
        return response({ update: options.method === "POST" ? { configured: true, available: true, current: "1.2.1", latest: "1.2.2", checkedAt: "2026-10-19T10:00:00.000Z" } : { configured: true, available: false, current: "1.2.1", checkedAt: "2026-10-18T10:00:00.000Z" } });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), sandbox, { filename });
  const api = sandbox.module.exports;
  return {
    api, button, panel, nav, content, close, appName, document, profile: () => profile, startup,
    savedProfiles, startupPatches, settingPatches, appearanceChanges, statusRequests, statusApplies,
    backupRequests, backups: () => backups, recycleActions, aboutRequests, confirmations, clipboardWrites,
    startupRecords: () => startupRecords, startupCreates, startupDeletes, startupReloads: () => startupReloads,
    locationActions, preparedToLeave: () => preparedToLeave, localStorage, sandbox, windowListeners,
    setSettingsFailure: (value) => { settingsFailure = value; },
    setProfileFailure: (value) => { profileFailure = value; },
    setStatusFailure: (value) => { statusFailure = value; },
    setBackupFailure: (value) => { backupFailure = value; },
    setAboutVerifyFailure: (value) => { aboutVerifyFailure = value; },
    setStartupDeleteFailure: (value) => { startupDeleteFailure = value; },
    setStartupCreateFailure: (value) => { startupCreateFailure = value; },
    setConfirmResult: (value) => { confirmResult = value; },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const find = (root, predicate) => descendants(root).find(predicate) || null;
const status = (root) => find(root, (node) => node.className.split(/\s+/).includes("settings-status") && !node.className.split(/\s+/).includes("settings-import-status"));

test("the panel opens on the saved section, navigates by keyboard and closes accessibly", async () => {
  const reopened = makeBrowser({ storedSection: "general" });
  await flush();
  await reopened.button.click();
  await flush();
  assert.equal(reopened.panel.open, true);
  assert.equal(reopened.button.getAttribute("aria-expanded"), "true");
  assert.ok(find(reopened.content, (node) => node.className.includes("settings-section-general")));
  const items = reopened.nav.querySelectorAll("[data-settings-section]");
  assert.equal(items.length, 9);
  assert.equal(items[0].getAttribute("aria-current"), null);
  assert.equal(items[3].getAttribute("aria-current"), "page");
  items[3].focus();
  let prevented = false;
  await reopened.nav.dispatch("keydown", { target: items[3], key: "Home", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(reopened.document.activeElement, items[0]);
  await reopened.close.click();
  assert.equal(reopened.panel.open, false);
  assert.equal(reopened.button.getAttribute("aria-expanded"), "false");
  assert.equal(reopened.document.activeElement, reopened.button);
});

test("General validates edits, normalizes time zones and reports save failures", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("general");
  await flush();
  const appName = find(browser.content, (node) => node.tagName === "input" && node.maxLength === 60);
  appName.value = "   ";
  await appName.dispatch("change");
  assert.equal(appName.value, SettingsStore.DEFAULTS.appName);
  assert.equal(status(browser.content).dataset.kind, "error");

  appName.value = "  Northwind   Desk ";
  await appName.dispatch("change");
  await flush();
  assert.equal(browser.settingPatches.at(-1).appName, "Northwind Desk");
  assert.equal(browser.appName.textContent, "Northwind Desk");
  assert.equal(status(browser.content).dataset.kind, "ok");

  const pageSize = find(browser.content, (node) => node.tagName === "input" && node.type === "number");
  pageSize.value = "300";
  await pageSize.dispatch("change");
  assert.equal(pageSize.value, "25");
  assert.equal(status(browser.content).dataset.kind, "error");

  const zone = find(browser.content, (node) => node.tagName === "input" && node.type === "search");
  zone.value = "new york";
  await zone.dispatch("change");
  await flush();
  assert.equal(zone.value, "America/New_York");
  assert.equal(browser.settingPatches.at(-1).timeZone, "America/New_York");

  browser.setSettingsFailure(true);
  appName.value = "Unsaved desk";
  await appName.dispatch("change");
  assert.match(status(browser.content).textContent, /settings write refused/);
  assert.equal(status(browser.content).dataset.kind, "error");
});

test("Startup profile edits save through the page and show API and outbox errors", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("profile");
  await flush();
  const oneLiner = find(browser.content, (node) => node.tagName === "input" && node.maxLength === 160);
  oneLiner.value = "  Robotics for small teams  ";
  await oneLiner.dispatch("change");
  assert.equal(browser.profile().oneLiner, "Robotics for small teams");
  assert.equal(status(browser.content).dataset.kind, "ok");

  browser.setProfileFailure(true);
  const industry = find(browser.content, (node) => node.tagName === "input" && node.maxLength === 120 && node.autocomplete === "off");
  industry.value = "Robotics systems";
  await industry.dispatch("change");
  assert.match(status(browser.content).textContent, /profile save refused/);
  assert.equal(status(browser.content).dataset.kind, "error");
  browser.setProfileFailure(false);

  const addLink = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.profile.linkAdd");
  await addLink.click();
  const linkList = find(browser.content, (node) => node.className.includes("settings-link-list"));
  const url = find(linkList, (node) => node.tagName === "input" && node.type === "url");
  url.value = "https://github.com/northwind/robotics";
  await url.dispatch("change");
  assert.equal(browser.profile().links[0].type, "github");
  assert.equal(browser.profile().links[0].url, url.value);

  const name = find(browser.content, (node) => node.tagName === "input" && node.autocomplete === "organization");
  browser.sandbox.fetch = async (requestUrl, options = {}) => {
    if (requestUrl === `/api/startups/${browser.startup.id}` && options.method === "PATCH") return { ok: false, status: 503, json: async () => ({ message: "startup write refused" }) };
    return { ok: true, json: async () => ({ targetLength: 1000, softMinLength: 400, softMaxLength: 2500, tips: [] }) };
  };
  name.value = "Northwind Labs";
  await name.dispatch("change");
  assert.match(status(browser.content).textContent, /startup write refused/);
  assert.equal(status(browser.content).dataset.kind, "error");

  const invalidCap = find(browser.content, (node) => node.tagName === "input" && node.max === 1000);
  invalidCap.value = "1001";
  await invalidCap.dispatch("change");
  assert.equal(invalidCap.value, "6");
  assert.equal(status(browser.content).dataset.kind, "error");
});

test("profile saves its remaining fields, guided constraint text, links and icon uploads", async () => {
  const browser = makeBrowser({ resizeIconFile: async () => "data:image/png;base64,cG5n" });
  await flush();
  browser.api.open("profile");
  await flush();

  const name = find(browser.content, (node) => node.tagName === "input" && node.autocomplete === "organization");
  name.value = "  ";
  await name.dispatch("change");
  assert.equal(name.value, "Northwind Robotics");
  assert.equal(status(browser.content).dataset.kind, "error");

  const description = find(browser.content, (node) => node.tagName === "textarea" && node.maxLength === 4000);
  description.value = "  Warehouse robots  ";
  await description.dispatch("change");
  assert.equal(browser.profile().description, "Warehouse robots");
  const homeRegionField = find(browser.content, (node) => node.className === "settings-field" && node.children[0]?.textContent === "settings.profile.homeRegion");
  const homeRegion = homeRegionField.children[1];
  homeRegion.value = "  Pacific Northwest ";
  await homeRegion.dispatch("change");
  assert.equal(browser.profile().homeRegion, "Pacific Northwest");
  const entityType = find(browser.content, (node) => node.tagName === "input" && node.maxLength === 80);
  entityType.value = "  LLC ";
  await entityType.dispatch("change");
  assert.equal(browser.profile().entityType, "LLC");

  const website = find(browser.content, (node) => node.tagName === "input" && node.autocomplete === "url");
  website.value = " https://northwind.example ";
  await website.dispatch("change");
  assert.equal(browser.profile().website, "https://northwind.example");
  const selects = descendants(browser.content).filter((node) => node.tagName === "select");
  const country = selects.find((select) => select.children.some((option) => option.value === "US"));
  const currency = selects.find((select) => select.children.some((option) => option.value === "EUR"));
  country.value = "US";
  await country.dispatch("change");
  currency.value = "EUR";
  await currency.dispatch("change");
  assert.equal(browser.profile().country, "US");
  assert.equal(browser.profile().currency, "EUR");

  await find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.profile.linkAdd").click();
  let linkRow = find(browser.content, (node) => node.className === "settings-link-row");
  const type = find(linkRow, (node) => node.tagName === "select");
  type.value = "linkedin";
  await type.dispatch("change");
  assert.equal(browser.profile().links[0].type, "linkedin");
  const linkUrl = find(linkRow, (node) => node.tagName === "input" && node.type === "url");
  linkUrl.value = "https://github.com/northwind/robotics";
  await linkUrl.dispatch("change");
  assert.equal(browser.profile().links[0].type, "github");
  await find(linkRow, (node) => node.tagName === "button").click();
  assert.equal(browser.profile().links.length, 0);

  const constraints = find(browser.content, (node) => node.tagName === "textarea" && node.maxLength === 20000);
  const counter = find(browser.content, (node) => node.className.includes("constraints-counter"));
  await find(browser.content, (node) => node.tagName === "button" && node.textContent === "Budget").click();
  assert.equal(constraints.value, "Budget paragraph");
  assert.equal(browser.profile().aiContext, "Budget paragraph");
  assert.ok(counter.classList.contains("is-warning"));
  constraints.value = "A".repeat(500);
  await constraints.dispatch("input");
  assert.equal(counter.classList.contains("is-warning"), false);
  await constraints.dispatch("change");
  assert.equal(browser.profile().aiContext.length, 500);

  const iconInput = find(browser.content, (node) => node.tagName === "input" && node.type === "file");
  iconInput.files = [{ name: "northwind.png", type: "image/png", size: 12 }];
  await iconInput.dispatch("change");
  assert.equal(iconInput.value, "");
  assert.equal(browser.startupPatches.at(-1).icon, "data:image/png;base64,cG5n");
  const removeIcon = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.profile.iconRemove");
  assert.equal(removeIcon.disabled, false);
  await removeIcon.click();
  assert.equal(browser.startupPatches.at(-1).icon, "");
  assert.equal(removeIcon.disabled, true);

  const unsupported = makeBrowser();
  await flush();
  unsupported.api.open("profile");
  await flush();
  const badIcon = find(unsupported.content, (node) => node.tagName === "input" && node.type === "file");
  badIcon.files = [{ name: "notes.txt", type: "text/plain", size: 10 }];
  await badIcon.dispatch("change");
  assert.equal(status(unsupported.content).dataset.kind, "error");
  assert.equal(status(unsupported.content).textContent, "settings.profile.iconType");
});

test("profile controls explain when the page save bridge is unavailable", async () => {
  const browser = makeBrowser();
  await flush();
  browser.sandbox.StartupTrackerPage = null;
  browser.api.open("profile");
  await flush();
  assert.equal(status(browser.content).dataset.kind, "error");
  assert.equal(status(browser.content).textContent, "settings.profile.notReady");
  assert.ok(descendants(browser.content).filter((node) => ["input", "textarea", "select"].includes(node.tagName)).every((control) => control.disabled));
});

test("Appearance changes update the live mirror and persist the selected theme", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("appearance");
  await flush();
  const dark = find(browser.content, (node) => node.tagName === "input" && node.type === "radio" && node.value === "dark");
  dark.checked = true;
  await dark.dispatch("change");
  await flush();
  assert.equal(browser.settingPatches.at(-1).appearance.mode, "dark");
  assert.ok(browser.appearanceChanges.some((entry) => entry.mode === "dark"));

  const ledger = find(browser.content, (node) => node.tagName === "input" && node.type === "radio" && node.value === "ledger");
  ledger.checked = true;
  await ledger.dispatch("change");
  await flush();
  assert.equal(browser.settingPatches.at(-1).appearance.theme, "ledger");
  assert.ok(browser.appearanceChanges.some((entry) => entry.theme === "ledger"));
});

test("status editor validates labels, adds and reorders entries, and deletes with record migration", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("statuses");
  await flush();

  let waiting = find(browser.content, (node) => node.dataset.statusLabel === "statuses:waiting");
  waiting.value = "  ";
  await waiting.dispatch("change");
  assert.equal(waiting.value, "Waiting");
  assert.equal(status(browser.content).dataset.kind, "error");

  waiting.value = "  On hold ";
  await waiting.dispatch("change");
  await flush();
  assert.equal(browser.statusRequests.at(-1)[2].statuses.statuses.find((entry) => entry.id === "waiting").label, "On hold");
  assert.equal(Object.keys(browser.statusApplies.at(-1).options).length, 0);

  const addInput = find(browser.content, (node) => node.tagName === "input" && node.placeholder === "settings.statuses.newPlaceholder");
  addInput.value = "Queued";
  await addInput.dispatch("keydown", { key: "Enter" });
  await flush();
  const addedId = browser.statusRequests.at(-1)[2].statuses.statuses.find((entry) => entry.label === "Queued").id;
  assert.ok(addedId);
  const moveUp = find(browser.content, (node) => node.dataset.statusMove === `statuses:${addedId}:moveUp`);
  await moveUp.click();
  await flush();
  assert.equal(browser.statusRequests.at(-1)[2].statuses.statuses.findIndex((entry) => entry.id === addedId), 1);

  const deleteButton = find(browser.content, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.statuses.delete:"));
  await deleteButton.click();
  const deleteConfirm = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.statuses.deleteConfirm");
  await deleteConfirm.click();
  await flush();
  assert.equal(browser.statusRequests.at(-1)[2].moveTo, "new");
  assert.equal(browser.statusRequests.at(-1)[2].origin, "ui");
  assert.equal(browser.statusApplies.at(-1).options.recordsMoved, true);
  assert.equal(status(browser.content).dataset.kind, "ok");

  browser.setStatusFailure(true);
  const remaining = find(browser.content, (node) => node.dataset.statusLabel === "statuses:waiting");
  remaining.value = "Waiting on server";
  await remaining.dispatch("change");
  await flush();
  assert.equal(status(browser.content).dataset.kind, "error");
  assert.match(status(browser.content).textContent, /status write refused/);
});

test("General backup sits above the startup backups, exports everything and restores a full backup", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("backups");
  await flush();
  const all = descendants(browser.content);
  const general = all.find((node) => node.className.includes("settings-general-backup"));
  const create = all.find((node) => node.className.includes("settings-backup-create"));
  assert.ok(general, "the General backup block is in Settings > Backups");
  assert.ok(create, "the startup backup controls are still there");
  assert.ok(all.indexOf(general) < all.indexOf(create), "General backup comes before the startup backups");
  const exportButton = find(general, (node) => node.tagName === "button" && node.className.includes("primary-button"));
  assert.ok(exportButton, "the full backup is one zip download button");
  assert.equal(find(general, (node) => node.className.includes("settings-export-progress")).hidden, true, "the progress bar takes no space before export");
  assert.equal(find(general, (node) => node.className.includes("settings-export-status")).hidden, true, "the export status takes no space before export");
  assert.match(general.textContent, /settings\.backups\.generalWarning/);
  const columns = find(general, (node) => node.className.includes("settings-general-columns"));
  const exportSide = find(columns, (node) => node.className.includes("settings-general-export"));
  assert.ok(exportSide, "export sits on the left");
  assert.ok(columns.children.indexOf(exportSide) < columns.children.indexOf(find(columns, (node) => node.className.includes("settings-general-import"))), "restore sits on the right");

  const generalImport = all.find((node) => node.className.includes("settings-general-import"));
  const input = find(generalImport, (node) => node.tagName === "input" && node.type === "file");
  input.files = [{ name: "everything.zip", type: "application/zip" }];
  await input.dispatch("change");
  await flush();
  const card = find(generalImport, (node) => node.className.includes("settings-import-card"));
  assert.ok(card, "the general backup preview appears");
  assert.match(card.textContent, /settings\.import\.appBackupSummary/);
  assert.match(card.textContent, /settings\.import\.appBackupMedia/);

  // The startup picker below accepts startup exports only.
  const startupImport = all.find((node) => node.className.includes("settings-startup-import"));
  const startupInput = find(startupImport, (node) => node.tagName === "input" && node.type === "file");
  startupInput.files = [{ name: "everything.zip", type: "application/zip" }];
  await startupInput.dispatch("change");
  await flush();
  const startupStatus = find(startupImport, (node) => node.className.includes("settings-import-status"));
  assert.equal(startupStatus.dataset.kind, "error");
  assert.match(startupStatus.textContent, /settings\.import\.notStartup/);
  assert.equal(find(startupImport, (node) => node.className.includes("settings-import-card")), null);

  const restore = find(card, (node) => node.tagName === "button" && node.textContent === "settings.import.modes.appBackup");
  await restore.click();
  await flush();
  assert.equal(browser.preparedToLeave(), 1);
  assert.deepEqual(browser.locationActions.at(-1), ["reload"], "the page restarts on the restored data");
});

test("backup settings create pinned copies, validate retention, compare and restore selected records", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("backups");
  await flush();
  const form = find(browser.content, (node) => node.className.includes("settings-backup-create"));
  const label = find(form, (node) => node.tagName === "input");
  label.value = "Quarterly/@copy";
  await form.dispatch("submit");
  assert.equal(status(browser.content).dataset.kind, "error");
  assert.equal(browser.backupRequests.length, 0);

  label.value = "  Quarterly   copy  ";
  await form.dispatch("submit");
  await flush();
  assert.equal(browser.backupRequests[0][2].label, "Quarterly-copy");
  assert.equal(browser.preparedToLeave(), 1);
  assert.equal(browser.backups().length, 2);
  assert.equal(status(browser.content).dataset.kind, "ok");

  const backupItem = find(browser.content, (node) => node.className === "settings-backup");
  const compare = find(backupItem, (node) => node.tagName === "button" && node.textContent === "settings.backups.compare");
  await compare.click();
  const restore = find(backupItem, (node) => node.tagName === "button" && node.textContent === "settings.backups.restore");
  await restore.click();
  const restoreForm = find(backupItem, (node) => node.className.includes("settings-restore-form"));
  const scopeRadios = descendants(restoreForm).filter((node) => node.tagName === "input" && node.type === "radio");
  scopeRadios.find((node) => node.value === "startup").checked = false;
  scopeRadios.find((node) => node.value === "records").checked = true;
  await restoreForm.dispatch("submit");
  assert.match(status(browser.content).textContent, /tickFirst/);
  const selectedRecord = find(backupItem, (node) => node.tagName === "input" && node.type === "checkbox");
  selectedRecord.checked = true;
  await selectedRecord.dispatch("change");
  await restoreForm.dispatch("submit");
  await flush();
  const restoreRequest = browser.backupRequests.at(-1)[2];
  assert.equal(restoreRequest.scope, "records");
  assert.equal(restoreRequest.startupId, browser.startup.id);
  assert.equal(restoreRequest.origin, "ui");
  assert.deepEqual(restoreRequest.records, [{ section: "items", id: "old-target" }]);
  assert.equal(status(browser.content).dataset.kind, "ok");

  const exportSensitive = find(browser.content, (node) => node.tagName === "input" && node.type === "checkbox" && !node.checked);
  exportSensitive.checked = true;
  await exportSensitive.dispatch("change");
  const zipExport = find(browser.content, (node) => node.tagName === "a" && node.href.includes("export.zip"));
  assert.match(zipExport.href, /includeSensitive=1/);

  browser.setBackupFailure(true);
  label.value = "will-fail";
  await form.dispatch("submit");
  assert.equal(status(browser.content).dataset.kind, "error");
  assert.match(status(browser.content).textContent, /backup write refused/);
});

test("recycle bin persists retention and requires confirmation for permanent actions", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("recycle");
  await flush();

  const retention = find(browser.content, (node) => node.tagName === "select");
  retention.value = "30";
  await retention.dispatch("change");
  await flush();
  assert.deepEqual(browser.settingPatches.at(-1).recycleBin, { retentionDays: 30 });

  const restore = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.recycle.restore");
  await restore.click();
  assert.deepEqual(browser.recycleActions.at(-1), ["restore", "items", "deleted-1"]);

  browser.setConfirmResult(false);
  const deleteForever = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.recycle.deleteForever");
  await deleteForever.click();
  assert.equal(browser.recycleActions.length, 1);
  browser.setConfirmResult(true);
  await deleteForever.click();
  assert.deepEqual(browser.recycleActions.at(-1), ["delete", "items", "deleted-1"]);

  browser.setConfirmResult(false);
  const empty = find(browser.content, (node) => node.tagName === "button" && node.textContent.includes("settings.recycle.empty"));
  await empty.click();
  assert.equal(browser.recycleActions.length, 2);
  browser.setConfirmResult(true);
  await empty.click();
  assert.deepEqual(browser.recycleActions.at(-1), ["empty"]);
  assert.equal(status(browser.content).dataset.kind, "ok");
});

test("About checks database integrity, handles failures, checks updates and copies diagnostics", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("about");
  await flush();
  assert.ok(find(browser.content, (node) => node.tagName === "dd" && node.textContent === "/data/tracker.sqlite"));
  const verify = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.about.verify");
  await verify.click();
  await flush();
  assert.equal(browser.aboutRequests.find((request) => request[0] === "/api/about/verify")[2].origin, "ui");
  assert.equal(status(browser.content).dataset.kind, "ok");
  assert.match(find(browser.content, (node) => node.tagName === "dd" && node.className === "").textContent, /1\.2\.1/);

  const update = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.about.updateCheckNow");
  await update.click();
  await flush();
  assert.equal(browser.aboutRequests.at(-1)[1], "POST");
  assert.match(find(browser.content, (node) => node.className === "settings-hint" && node.getAttribute("role") === "status").textContent, /updateAvailable/);

  const copy = find(browser.content, (node) => node.tagName === "button" && node.textContent === "settings.about.copy");
  await copy.click();
  assert.deepEqual(browser.clipboardWrites, ["node tools/about.js"]);
  assert.equal(status(browser.content).dataset.kind, "ok");

  const failing = makeBrowser({ failAboutVerify: true });
  await flush();
  failing.api.open("about");
  await flush();
  await find(failing.content, (node) => node.tagName === "button" && node.textContent === "settings.about.verify").click();
  assert.equal(status(failing.content).dataset.kind, "error");
  assert.match(status(failing.content).textContent, /integrity check failed/);
});

test("startup management renames, archives, opens and deletes a different startup safely", async () => {
  const browser = makeBrowser();
  await flush();
  browser.api.open("startups");
  await flush();

  const rowFor = (name) => find(browser.content, (node) => node.className === "settings-startup-label" && node.textContent === name)?.closest("tr");
  const detailFor = (row) => row.parentElement.children[row.parentElement.children.indexOf(row) + 1];
  let row = rowFor("Second Startup");
  assert.ok(row);
  assert.ok(find(row, (node) => node.tagName === "td" && node.className === "is-number" && node.textContent === "3"));

  const openLink = find(row, (node) => node.tagName === "a" && node.href === "/s/northwind-2/");
  const modifiedClick = await openLink.dispatch("click", { button: 0, ctrlKey: true });
  assert.equal(modifiedClick.defaultPrevented, false);
  const normalClick = await openLink.dispatch("click", { button: 0 });
  assert.equal(normalClick.defaultPrevented, true);
  assert.deepEqual(browser.locationActions.at(-1), ["assign", "/s/northwind-2/"]);
  assert.equal(browser.preparedToLeave(), 1);

  const rename = find(row, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.startups.renameNamed:"));
  await rename.click();
  let detail = detailFor(row);
  let form = find(detail, (node) => node.tagName === "form");
  const name = find(form, (node) => node.tagName === "input");
  name.value = "   ";
  await form.dispatch("submit");
  assert.equal(status(browser.content).dataset.kind, "error");
  name.value = " Revised Startup ";
  await form.dispatch("submit");
  await flush();
  assert.equal(browser.startupPatches.at(-1).name, "Revised Startup");
  assert.equal(browser.startupPatches.at(-1).origin, "ui");
  assert.equal(status(browser.content).dataset.kind, "ok");

  row = rowFor("Revised Startup");
  const archive = find(row, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.startups.archiveNamed:"));
  await archive.click();
  await flush();
  assert.equal(browser.startupPatches.at(-1).archived, true);
  assert.ok(find(rowFor("Revised Startup"), (node) => node.className === "settings-badge is-muted"));

  row = rowFor("Revised Startup");
  const unarchive = find(row, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.startups.unarchiveNamed:"));
  await unarchive.click();
  await flush();
  assert.equal(browser.startupPatches.at(-1).archived, false);

  row = rowFor("Revised Startup");
  await find(row, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.startups.deleteNamed:")).click();
  detail = detailFor(row);
  form = find(detail, (node) => node.className.includes("settings-danger-zone"));
  const typedName = find(form, (node) => node.tagName === "input");
  const deleteConfirm = find(form, (node) => node.textContent === "settings.startups.deleteForever");
  assert.equal(deleteConfirm.disabled, true);
  typedName.value = "Wrong name";
  await typedName.dispatch("input");
  assert.equal(deleteConfirm.disabled, true);
  typedName.value = "Revised Startup";
  await typedName.dispatch("input");
  assert.equal(deleteConfirm.disabled, false);
  browser.setStartupDeleteFailure(true);
  await form.dispatch("submit");
  assert.equal(deleteConfirm.disabled, false);
  assert.match(status(browser.content).textContent, /startup delete refused/);
  browser.setStartupDeleteFailure(false);
  await form.dispatch("submit");
  await flush();
  assert.deepEqual(browser.startupDeletes, ["northwind-2", "northwind-2"]);
  assert.equal(rowFor("Revised Startup"), undefined);
  assert.equal(status(browser.content).dataset.kind, "ok");
});

test("add startup validates the name and submits selected copy options", async () => {
  const browser = makeBrowser({ failStartupCreate: true });
  await flush();
  browser.api.open("startups");
  await flush();
  let form = find(browser.content, (node) => node.className === "settings-add-startup");
  const name = find(form, (node) => node.tagName === "input" && node.maxLength === 120);
  await form.dispatch("submit");
  assert.equal(status(browser.content).dataset.kind, "error");

  name.value = "Northwind Field Ops";
  const copyFrom = find(form, (node) => node.tagName === "select");
  copyFrom.value = "northwind-1";
  await copyFrom.dispatch("change");
  const copyOptions = find(form, (node) => node.tagName === "fieldset");
  assert.equal(copyOptions.hidden, false);
  find(form, (node) => node.tagName === "input" && node.type === "checkbox" && node.value === "website").checked = false;
  find(form, (node) => node.tagName === "input" && node.id.startsWith("copy-records")).checked = true;
  await form.dispatch("submit");
  assert.equal(browser.startupCreates[0].name, "Northwind Field Ops");
  assert.equal(browser.startupCreates[0].copySettingsFrom, "northwind-1");
  assert.equal(browser.startupCreates[0].copyRecords, true);
  assert.ok(!browser.startupCreates[0].copyProfileFields.includes("website"));
  assert.equal(browser.startupCreates[0].origin, "ui");
  assert.equal(status(browser.content).dataset.kind, "error");
  assert.match(status(browser.content).textContent, /startup create refused/);

  browser.setStartupCreateFailure(false);
  form = find(browser.content, (node) => node.className === "settings-add-startup");
  await form.dispatch("submit");
  await flush();
  assert.ok(browser.startupRecords().some((entry) => entry.name === "Northwind Field Ops"));
  assert.equal(status(browser.content).dataset.kind, "ok");
  assert.match(status(browser.content).textContent, /addedNamed/);
});

test("current startup archive and deletion navigate away only after the requested operation", async () => {
  const archive = makeBrowser({ confirm: false });
  await flush();
  archive.api.open("startups");
  await flush();
  const currentRow = find(archive.content, (node) => node.className === "settings-startup-label" && node.textContent === "Northwind Robotics").closest("tr");
  const archiveButton = find(currentRow, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.startups.archiveNamed:"));
  await archiveButton.click();
  assert.equal(archive.startupPatches.length, 0);
  assert.equal(archive.locationActions.length, 0);
  archive.setConfirmResult(true);
  await archiveButton.click();
  await flush();
  assert.equal(archive.startupPatches.at(-1).archived, true);
  assert.deepEqual(archive.locationActions.at(-1), ["assign", "/"]);

  const remove = makeBrowser();
  await flush();
  remove.api.open("startups");
  await flush();
  const row = find(remove.content, (node) => node.className === "settings-startup-label" && node.textContent === "Northwind Robotics").closest("tr");
  await find(row, (node) => node.tagName === "button" && node.getAttribute("aria-label")?.startsWith("settings.startups.deleteNamed:")).click();
  const detail = row.parentElement.children[row.parentElement.children.indexOf(row) + 1];
  const form = find(detail, (node) => node.className.includes("settings-danger-zone"));
  find(form, (node) => node.tagName === "input").value = "Northwind Robotics";
  await form.dispatch("submit");
  await flush();
  assert.deepEqual(remove.startupDeletes, ["northwind-1"]);
  assert.deepEqual(remove.locationActions.at(-1), ["assign", "/"]);
});
