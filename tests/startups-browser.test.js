"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const filename = path.join(__dirname, "../public/js/startups.js");
const source = fs.readFileSync(filename, "utf8");

class Element {
  constructor(document, tagName) {
    this.ownerDocument = document;
    this.tagName = tagName.toUpperCase();
    this.attributes = {};
    this.dataset = new Proxy({}, { set: (target, key, value) => {
      target[key] = String(value);
      this.attributes[`data-${String(key).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`] = String(value);
      return true;
    } });
    this.childNodes = [];
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this._text = "";
    this.value = "";
  }

  set className(value) { this._className = String(value); }
  get className() { return this._className || ""; }
  get classList() {
    return {
      add: (name) => { if (!this.classList.contains(name)) this.className = `${this.className} ${name}`.trim(); },
      remove: (name) => { this.className = this.className.split(/\s+/).filter((entry) => entry && entry !== name).join(" "); },
      contains: (name) => this.className.split(/\s+/).includes(name),
    };
  }
  set textContent(value) { this.childNodes = []; this._text = String(value ?? ""); }
  get textContent() { return this._text + this.childNodes.map((child) => child.textContent).join(""); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  append(...children) { children.forEach((child) => this.appendChild(child instanceof Element ? child : this.ownerDocument.createTextNode(child))); }
  appendChild(child) {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.childNodes.forEach((child) => { child.parentNode = null; });
    this.childNodes = [];
    this._text = "";
    this.append(...children);
  }
  replaceWith(replacement) {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.childNodes.indexOf(this);
    replacement.parentNode = parent;
    parent.childNodes[index] = replacement;
    this.parentNode = null;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
    this.parentNode = null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  click() { return this.dispatch("click", { button: 0 }); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatch("close", { bubbles: false }); }
  reset() { this.querySelectorAll("input, select").forEach((node) => { node.value = ""; }); }
  contains(target) { return this === target || this.childNodes.some((child) => child.contains(target)); }
  matches(selector) {
    if (selector.startsWith("#")) return this.getAttribute("id") === selector.slice(1);
    if (selector.startsWith(".")) return this.classList.contains(selector.slice(1));
    const match = selector.match(/^(?:(\w+))?(?:\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\])?$/);
    if (!match) return false;
    const [, tag, attribute, value] = match;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (!attribute) return Boolean(tag);
    const actual = this.getAttribute(attribute);
    return actual !== null && (value === undefined || actual === value);
  }
  closest(selector) {
    for (let node = this; node; node = node.parentNode) if (node.matches?.(selector)) return node;
    return null;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const selectors = selector.split(",").map((part) => part.trim());
    const found = [];
    const visit = (node) => node.childNodes.forEach((child) => {
      if (selectors.some((part) => child.matches(part))) found.push(child);
      visit(child);
    });
    visit(this);
    return found;
  }
  async dispatch(type, details = {}) {
    const event = {
      target: this,
      bubbles: true,
      ...details,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    for (let node = this; node; node = event.bubbles && !event.stopped ? node.parentNode : null) {
      for (const handler of node.listeners.get(type) || []) await handler(event);
    }
    return event;
  }
}

class Document extends Element {
  constructor() {
    super(null, "document");
    this.ownerDocument = this;
    this.documentElement = new Element(this, "html");
    this.documentElement.parentNode = this;
    this.body = new Element(this, "body");
    this.documentElement.appendChild(this.body);
    this.childNodes = [this.documentElement];
    this.activeElement = null;
    this.title = "";
  }
  createElement(tagName) { return new Element(this, tagName); }
  createTextNode(text) { const node = this.createElement("#text"); node.textContent = text; return node; }
  querySelector(selector) { return this.documentElement.matches(selector) ? this.documentElement : this.documentElement.querySelector(selector); }
  querySelectorAll(selector) { return this.documentElement.querySelectorAll(selector); }
}

function appendElement(document, parent, tagName, id) {
  const node = document.createElement(tagName);
  if (id) node.setAttribute("id", id);
  parent.appendChild(node);
  return node;
}

function browser({ startupId = "acme-0001", startups = [], statusReads = {}, failListReads = [], postError = false, wizard, settingsPanel, prepareToLeave = async () => {} } = {}) {
  const document = new Document();
  const switcher = appendElement(document, document.body, "aside", "startupSwitcher");
  const switcherButton = appendElement(document, switcher, "button", "startupSwitcherButton");
  const switcherName = appendElement(document, switcherButton, "span", "startupSwitcherName");
  const switcherIcon = appendElement(document, switcherButton, "span", "startupSwitcherIcon");
  const switcherMenu = appendElement(document, switcher, "div", "startupSwitcherMenu");
  switcherMenu.hidden = true;
  const favicon = appendElement(document, document.body, "link", "appFavicon");
  const breadcrumb = appendElement(document, document.body, "span", "breadcrumbStartup");
  const version = appendElement(document, document.body, "span", "appVersionLabel");
  const dialogRoot = appendElement(document, document.body, "dialog", "newStartupDialog");
  const dialogForm = appendElement(document, dialogRoot, "form", "newStartupForm");
  const dialogName = appendElement(document, dialogForm, "input", "newStartupName");
  const copyFrom = appendElement(document, dialogForm, "select", "newStartupCopyFrom");
  const dialogError = appendElement(document, dialogForm, "p", "newStartupError");
  const dialogSubmit = appendElement(document, dialogForm, "button", "newStartupSubmit");
  const dialogCancel = appendElement(document, dialogRoot, "button", "newStartupCancel");
  const firstScreen = appendElement(document, document.body, "section", "firstStartupScreen");
  firstScreen.hidden = true;
  const firstForm = appendElement(document, firstScreen, "form", "firstStartupForm");
  const firstName = appendElement(document, firstForm, "input", "firstStartupName");
  const firstError = appendElement(document, firstForm, "p", "firstStartupError");
  const firstSubmit = appendElement(document, firstForm, "button", "firstStartupSubmit");
  const firstSetup = appendElement(document, firstScreen, "button", "firstStartupSetup");
  let postCount = 0;
  const requests = [];
  const assignments = [];
  const replacements = [];
  const prepared = [];
  const events = [];
  const subscriptions = [];
  const watchCalls = [];
  const pages = [];
  let listReads = 0;
  dialogForm.reset = () => { dialogName.value = ""; copyFrom.value = ""; };
  const payloadResponse = (payload, ok = true, status = 200) => ({ ok, status, json: async () => payload });
  const context = {
    document,
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method || "GET", body: options.body, keepalive: options.keepalive });
      if (url === "/api/startups" && options.method === "POST") {
        postCount += 1;
        if (postError) return payloadResponse({ message: "No room" }, false, 507);
        return payloadResponse({ startup: { id: `new-${postCount}` } });
      }
      if (url === "/api/startups") {
        listReads += 1;
        if (failListReads.includes(listReads)) return payloadResponse({ message: "List unavailable" }, false, 503);
        return payloadResponse({ startups });
      }
      if (url === `/api/startups/${startupId}`) return payloadResponse({});
      return payloadResponse({});
    },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    CSS: { escape: (value) => String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
    StartupTrackerApi: {
      APP_VERSION: "1.2.3",
      hasStartup: Boolean(startupId),
      startupId,
      urls: { startups: "/api/startups", startup: (id) => `/api/startups/${id}` },
      pageUrl: (id) => `/s/${id}/`,
      readOutboxStatus: async (id) => {
        const reads = statusReads[id] || [{ hasUnsynced: false, pending: 0, conflicted: 0 }];
        const index = (context.StartupTrackerApi.reads[id] || 0);
        context.StartupTrackerApi.reads[id] = index + 1;
        return reads[Math.min(index, reads.length - 1)];
      },
      reads: {},
    },
    StartupTrackerI18n: { ready: Promise.resolve(), t: (key) => key },
    StartupTrackerIcon: {
      iconFor: (startup) => startup?.icon || `monogram:${startup?.name || "?"}`,
      iconMimeType: (value) => value.startsWith("data:image/png") ? "image/png" : "image/svg+xml",
    },
    StartupTrackerSettings: {
      get: () => ({ appName: "My Tracker" }),
      subscribe: (listener) => { subscriptions.push(listener); return () => {}; },
    },
    StartupTrackerPage: { prepareToLeave: async () => { prepared.push("save"); await prepareToLeave(); } },
    StartupTrackerSettingsPanel: settingsPanel,
    StartupTrackerSetupWizard: wizard,
    location: {
      assign: (url) => assignments.push(url),
      replace: (url) => replacements.push(url),
    },
    addEventListener() {},
    dispatchEvent: (event) => { events.push(event); return true; },
  };
  context.window = context;
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename });
  return {
    document, requests, assignments, replacements, prepared, events, subscriptions, watchCalls, pages,
    ui: { switcher, switcherButton, switcherName, switcherIcon, switcherMenu, favicon, breadcrumb, version, dialogRoot, dialogForm, dialogName, copyFrom, dialogError, dialogSubmit, dialogCancel, firstScreen, firstForm, firstName, firstError, firstSubmit, firstSetup },
    context,
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const menuItems = (menu) => menu.querySelectorAll('[role="menuitem"]');
const attrItem = (root, name, value) => root.querySelector(`[data-${name}="${value}"]`);

test("the startup switcher renders status and identity, supports keyboard focus and creates a startup", async () => {
  const startups = [
    { id: "acme-0001", name: "Acme", icon: "data:image/png;base64,acme" },
    { id: "beta-0002", name: "Beta" },
    { id: "old-0003", name: "Archived", archived: true },
  ];
  const managedSections = [];
  const page = browser({
    startups,
    statusReads: { "beta-0002": [{ hasUnsynced: true, pending: 2, conflicted: 1 }] },
    prepareToLeave: async () => { throw new Error("save hook failed"); },
    settingsPanel: { open: (section) => managedSections.push(section) },
  });
  await tick();
  const { document, ui, context, requests, prepared, assignments, events } = page;
  assert.equal(ui.switcherName.textContent, "Acme");
  assert.equal(ui.breadcrumb.textContent, "Acme");
  assert.equal(ui.version.textContent, "app.version");
  assert.equal(ui.favicon.href, "data:image/png;base64,acme");
  assert.equal(ui.favicon.type, "image/png");
  assert.equal(context.StartupTrackerStartups.current().name, "Acme");
  assert.equal(events.filter((event) => event.type === "startup-tracker:startup").length, 1);
  assert.equal(requests.find((request) => request.method === "PATCH").keepalive, true);

  assert.deepEqual(context.StartupTrackerApi.reads, {}, "closed switcher leaves other startup caches alone");
  await ui.switcherButton.dispatch("keydown", { key: "ArrowUp" });
  await tick();
  assert.equal(ui.switcherMenu.hidden, false);
  assert.equal(ui.switcherButton.getAttribute("aria-expanded"), "true");
  assert.equal(ui.switcher.classList.contains("open"), true);
  assert.equal(menuItems(ui.switcherMenu).length, 4, "archived startups are excluded, with New and Manage actions");
  assert.equal(document.activeElement.dataset.startupAction, "manage", "ArrowUp opens at the last menu item");
  const beta = attrItem(ui.switcherMenu, "startup-id", "beta-0002");
  assert.match(beta.textContent, /startups\.conflicted, startups\.unsynced/);
  assert.ok(beta.querySelector('[aria-hidden="true"]'), "the unsynced marker has a symbol");

  await ui.switcherMenu.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement.dataset.startupId, "acme-0001", "arrow keys wrap through menu items");
  await ui.switcherMenu.dispatch("keydown", { key: "ArrowUp" });
  assert.equal(document.activeElement.dataset.startupAction, "manage");
  await ui.switcherMenu.dispatch("keydown", { key: "ArrowDown" });
  await ui.switcherMenu.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(document.activeElement.dataset.startupId, "beta-0002");
  await ui.switcherMenu.dispatch("keydown", { key: "End" });
  assert.equal(document.activeElement.dataset.startupAction, "manage");
  await ui.switcherMenu.dispatch("keydown", { key: "Home" });
  assert.equal(document.activeElement.dataset.startupId, "acme-0001");
  await ui.switcherMenu.dispatch("keydown", { key: "Escape" });
  assert.equal(ui.switcherMenu.hidden, true);
  assert.equal(document.activeElement, ui.switcherButton);

  await ui.switcherButton.click();
  await tick();
  await ui.switcherMenu.dispatch("keydown", { key: "Tab" });
  assert.equal(ui.switcherMenu.hidden, true, "Tab closes the menu without trapping focus");
  await ui.switcherButton.click();
  await tick();
  await ui.switcherMenu.dispatch("keydown", { key: " " });
  assert.equal(ui.switcherMenu.hidden, true, "Space activates the focused current startup");

  await ui.switcherButton.click();
  await tick();
  const outside = document.createElement("div");
  document.body.appendChild(outside);
  await outside.click();
  assert.equal(ui.switcherMenu.hidden, true, "a click outside closes the menu");

  await ui.switcherButton.click();
  await tick();
  await attrItem(ui.switcherMenu, "startup-action", "manage").click();
  assert.deepEqual(managedSections, ["startups"]);
  assert.equal(ui.switcherMenu.hidden, true);

  await ui.switcherButton.click();
  await tick();
  await attrItem(ui.switcherMenu, "startup-action", "new").click();
  assert.equal(ui.dialogRoot.open, true);
  assert.equal(document.activeElement, ui.dialogName);
  assert.deepEqual(ui.copyFrom.childNodes.map((option) => [option.value, option.textContent]), [["", "startups.copyNothing"], ["acme-0001", "Acme"], ["beta-0002", "Beta"]]);

  await ui.dialogForm.dispatch("submit");
  assert.equal(ui.dialogError.hidden, false);
  assert.equal(ui.dialogError.textContent, "startups.nameRequired");
  ui.dialogName.value = "  New Co  ";
  ui.copyFrom.value = "beta-0002";
  await ui.dialogForm.dispatch("submit");
  const posted = requests.find((request) => request.method === "POST");
  assert.deepEqual(JSON.parse(posted.body), { name: "New Co", copySettingsFrom: "beta-0002", origin: "ui" });
  assert.deepEqual(prepared, ["save"]);
  assert.deepEqual(assignments, ["/s/new-1/"]);

  await ui.switcherButton.click();
  await tick();
  const switchEvent = await attrItem(ui.switcherMenu, "startup-id", "beta-0002").dispatch("click", { ctrlKey: true, button: 0 });
  assert.equal(switchEvent.defaultPrevented, undefined, "modified clicks keep the browser's link behavior");
  assert.equal(ui.switcherMenu.hidden, false);
  await attrItem(ui.switcherMenu, "startup-id", "beta-0002").dispatch("click", { button: 0 });
  await tick();
  assert.deepEqual(assignments, ["/s/new-1/", "/s/beta-0002/"]);
  assert.deepEqual(prepared, ["save", "save"], "a failed save hook does not block navigation");
});

test("the first-startup form validates and creates the first startup", async () => {
  const page = browser({ startupId: "", startups: [] });
  await tick();
  const { ui, document, requests, assignments } = page;
  assert.equal(document.documentElement.getAttribute("data-no-startup"), "");
  assert.equal(ui.firstScreen.hidden, false);
  assert.equal(document.activeElement, ui.firstName);
  assert.equal(ui.firstSetup.hidden, true, "the setup button is hidden when setup is not loaded");

  await ui.firstForm.dispatch("submit");
  assert.equal(ui.firstError.hidden, false);
  assert.equal(ui.firstError.textContent, "startups.nameRequired");
  ui.firstName.value = "First startup";
  await ui.firstForm.dispatch("submit");
  assert.deepEqual(JSON.parse(requests.find((request) => request.method === "POST").body), { name: "First startup", origin: "ui" });
  assert.deepEqual(assignments, ["/s/new-1/"]);
});

test("the root route picks the last opened startup and reports a failed startup list", async () => {
  const page = browser({ startupId: "", startups: [
    { id: "first-0001", name: "First", lastOpenedAt: "2025-01-01T00:00:00Z" },
    { id: "recent-0002", name: "Recent", lastOpenedAt: "2026-01-01T00:00:00Z" },
    { id: "old-0003", name: "Archived", archived: true, lastOpenedAt: "2027-01-01T00:00:00Z" },
  ] });
  await tick();
  assert.deepEqual(page.replacements, ["/s/recent-0002/"]);
  assert.equal(page.context.StartupTrackerStartups.pickStartup([{ id: "a" }, { id: "b" }]).id, "a", "without last-opened dates, the first open startup wins");
  assert.equal(page.context.StartupTrackerStartups.pickStartup([{ id: "a", archived: true }]), null);

  const failed = browser({ startupId: "", startups: [], failListReads: [1] });
  await tick();
  assert.equal(failed.ui.firstScreen.hidden, false);
  assert.equal(failed.ui.firstError.hidden, false);
  assert.equal(failed.ui.firstError.textContent, "startups.loadFailed");
});

test("the setup can return to the first-startup form after opening fails", async () => {
  const attempts = [];
  const page = browser({
    startupId: "",
    startups: [],
    wizard: { open: (options) => { attempts.push(options.mode); return Promise.reject(new Error("Setup unavailable")); } },
  });
  await tick();
  assert.deepEqual(attempts, ["full"]);
  assert.equal(page.ui.firstSetup.hidden, false);
  assert.equal(page.ui.firstScreen.hidden, false, "the wizard's rejection restores the fallback screen");
  await page.ui.firstSetup.click();
  await tick();
  assert.deepEqual(attempts, ["full", "full"]);
  assert.equal(page.ui.firstScreen.hidden, false, "closing through the setup callback restores the form");
});

test("missing dependencies fail clearly and a startup page tolerates a failed first list load", async () => {
  assert.throws(() => vm.runInNewContext(source, { window: {} }, { filename }), /must load before js\/startups\.js/);
  const page = browser({ startups: [{ id: "acme-0001", name: "Acme" }], failListReads: [1] });
  await tick();
  assert.equal(page.context.StartupTrackerStartups.current(), null);
  assert.equal(page.events.some((event) => event.type === "startup-tracker:startup"), false);
});

test("startup list reload errors preserve the cached view and a later reload updates an open menu", async () => {
  const startups = [{ id: "acme-0001", name: "Acme" }];
  const page = browser({ startups, failListReads: [2] });
  await tick();
  const { ui, context, events } = page;
  assert.deepEqual((await context.StartupTrackerStartups.reload()).map((startup) => startup.name), ["Acme"], "a failed reload returns the last known list");

  await ui.switcherButton.click();
  await tick();
  startups[0].name = "Acme renamed";
  startups.push({ id: "beta-0002", name: "Beta" });
  assert.deepEqual((await context.StartupTrackerStartups.reload()).map((startup) => startup.name), ["Acme renamed", "Beta"]);
  assert.equal(ui.switcherName.textContent, "Acme renamed");
  assert.ok(attrItem(ui.switcherMenu, "startup-id", "beta-0002"), "an open menu is refreshed after the list changes");
  assert.equal(events.filter((event) => event.type === "startup-tracker:startup").length, 2);
});

test("failed startup creation restores the dialog and first-startup form controls", async () => {
  const dialogPage = browser({ startups: [{ id: "acme-0001", name: "Acme" }], postError: true });
  await tick();
  await dialogPage.ui.switcherButton.click();
  await attrItem(dialogPage.ui.switcherMenu, "startup-action", "new").click();
  dialogPage.ui.dialogName.value = "New Co";
  await dialogPage.ui.dialogForm.dispatch("submit");
  assert.equal(dialogPage.ui.dialogError.textContent, "startups.createFailed");
  assert.equal(dialogPage.ui.dialogSubmit.disabled, false);
  assert.equal(dialogPage.ui.dialogSubmit.textContent, "startups.create");
  await dialogPage.ui.dialogCancel.click();
  assert.equal(dialogPage.ui.dialogRoot.open, false);
  assert.equal(dialogPage.document.activeElement, dialogPage.ui.switcherButton);

  const firstPage = browser({ startupId: "", startups: [], postError: true });
  await tick();
  firstPage.ui.firstName.value = "First startup";
  await firstPage.ui.firstForm.dispatch("submit");
  assert.equal(firstPage.ui.firstError.textContent, "startups.createFailed");
  assert.equal(firstPage.ui.firstSubmit.disabled, false);
  assert.equal(firstPage.document.activeElement, firstPage.ui.firstName);
});

