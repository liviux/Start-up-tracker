"use strict";

// Browser interactions for the app modal and live theme bar, without a DOM
// dependency. VM filenames stay absolute so c8 records the browser scripts.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

class Element {
  constructor(document, tagName) {
    this.ownerDocument = document;
    this.tagName = tagName.toLowerCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.dataset = {};
    this.listeners = new Map();
    this.style = {};
    this.className = "";
    this._text = "";
    this._html = "";
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.classes(), ...names])].join(" "); },
      remove: (...names) => { this.className = this.classes().filter((name) => !names.includes(name)).join(" "); },
      contains: (name) => this.classes().includes(name),
      toggle: (name, force) => {
        const add = force === undefined ? !this.classList.contains(name) : Boolean(force);
        if (add) this.classList.add(name);
        else this.classList.remove(name);
        return add;
      },
    };
  }

  classes() { return String(this.className).split(/\s+/).filter(Boolean); }
  get isConnected() { return this === this.ownerDocument.documentElement || this.parentElement?.isConnected || false; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this._text = String(value ?? ""); }
  get innerHTML() { return this._html; }
  set innerHTML(value) {
    this._html = String(value);
    this.replaceChildren();
    if (!this.classList.contains("modal-overlay")) return;
    const card = this.ownerDocument.createElement("div");
    card.setAttribute("role", "alertdialog");
    card.setAttribute("aria-modal", "true");
    const header = this.ownerDocument.createElement("div");
    const title = this.ownerDocument.createElement("h2");
    title.id = "appDialogTitle";
    header.append(title);
    const body = this.ownerDocument.createElement("div");
    const message = this.ownerDocument.createElement("p");
    message.className = "app-dialog-message";
    message.id = "appDialogMessage";
    body.append(message);
    const footer = this.ownerDocument.createElement("div");
    if (this._html.includes('data-dialog-answer="no"')) footer.append(this.answerButton("no", "secondary-button"));
    const yesClass = this._html.match(/<button class="([^"]+)" type="button" data-dialog-answer="yes"/)?.[1] || "primary-button";
    footer.append(this.answerButton("yes", yesClass));
    card.append(header, body, footer);
    this.append(card);
  }

  answerButton(answer, className) {
    const button = this.ownerDocument.createElement("button");
    button.className = className;
    button.setAttribute("data-dialog-answer", answer);
    return button;
  }

  append(...nodes) {
    for (const node of nodes.flat(Infinity)) {
      if (node == null) continue;
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children.forEach((node) => { node.parentElement = null; });
    this.children = [];
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
  }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((entry) => entry !== listener));
  }
  async dispatch(type, properties = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      ...properties,
    };
    await Promise.all((this.listeners.get(type) || []).map((listener) => listener(event)));
    return event;
  }
  focus() { this.ownerDocument.activeElement = this; }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  matches(selector) {
    if (selector.startsWith(".")) return this.classes().includes(selector.slice(1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const attribute = selector.match(/^\[([^\]=]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
    if (attribute) {
      const [, name, value] = attribute;
      const dataKey = name.startsWith("data-") ? name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()) : "";
      const actual = this.attributes[name] ?? (dataKey ? this.dataset[dataKey] : undefined);
      return actual !== undefined && (value === undefined || String(actual) === value);
    }
    return this.tagName === selector.toLowerCase();
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [child, ...child.querySelectorAll(selector)]).filter((child) => child.matches(selector));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeDocument() {
  const doc = { activeElement: null };
  doc.documentElement = new Element(doc, "html");
  doc.body = new Element(doc, "body");
  doc.documentElement.append(doc.body);
  doc.createElement = (tagName) => new Element(doc, tagName);
  doc.contains = (node) => Boolean(node?.isConnected);
  doc.querySelector = (selector) => doc.documentElement.querySelector(selector);
  return doc;
}

function loadScript(file, sandbox) {
  const filename = path.resolve(__dirname, "../public", file);
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), sandbox, { filename });
  return sandbox;
}

function rootListeners() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      const current = listeners.get(type) || [];
      current.push(listener);
      listeners.set(type, current);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) || []).filter((entry) => entry !== listener));
    },
    emit(type, properties = {}) {
      const event = { type, defaultPrevented: false, propagationStopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...properties };
      for (const listener of listeners.get(type) || []) listener(event);
      return event;
    },
    count(type) { return (listeners.get(type) || []).length; },
  };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (predicate()) return;
    await new Promise(setImmediate);
  }
  assert.fail("expected UI state did not appear");
}

function loadDialog() {
  const document = makeDocument();
  const settingsButton = document.createElement("button");
  settingsButton.id = "settingsButton";
  document.body.append(settingsButton);
  const rootEvents = rootListeners();
  const sandbox = {
    document,
    StartupTrackerSettings: { get: () => ({ appName: "  Field Notes  " }) },
    StartupTrackerI18n: { t: (key) => ({ "app.name": "Tracker", "dialog.ok": "Continue", "dialog.cancel": "Cancel" })[key] || key },
    ...rootEvents,
  };
  loadScript("js/dialog.js", sandbox);
  return { document, settingsButton, sandbox, dialog: sandbox.StartupTrackerDialog, rootEvents };
}

function loadLiveThemes({ savedTheme = "studio", sessionValue = null, save } = {}) {
  const document = makeDocument();
  const settingsButton = document.createElement("button");
  settingsButton.id = "settingsButton";
  document.body.append(settingsButton);
  const session = new Map(sessionValue ? [["startup-tracker-live-themes", sessionValue]] : []);
  const customEvents = [];
  const dispatched = [];
  const themeListeners = new Set();
  const saved = [];
  const timers = [];
  let theme = savedTheme;
  let translated = false;
  const Appearance = {
    THEMES: ["studio", "noir", "rose"],
    THEME_CODES: { studio: "STU", noir: "NOI", rose: "ROS" },
    get: () => ({ mode: "dark", theme }),
    apply(value) { theme = value.theme; themeListeners.forEach((listener) => listener()); },
    subscribe(listener) { themeListeners.add(listener); return () => themeListeners.delete(listener); },
  };
  const i18n = {
    ready: Promise.resolve(),
    t(key, params) {
      if (!translated) return key;
      if (key === "settings.appearance.tryLiveTitle") return "Try themes live";
      if (key === "settings.appearance.tryLiveTheme") return `Try the ${params.name} theme`;
      if (key === "settings.appearance.tryLiveClose") return "Close live themes";
      return key;
    },
  };
  const sandbox = {
    document,
    StartupTrackerAppearance: Appearance,
    StartupTrackerI18n: i18n,
    StartupTrackerSettings: { save: (value) => {
      saved.push(value);
      return save ? save(value, saved.length) : Promise.resolve(value);
    } },
    CSS: { escape: (value) => value },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    dispatchEvent: (event) => { dispatched.push(event); return true; },
    sessionStorage: {
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, value),
      removeItem: (key) => session.delete(key),
    },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
    clearTimeout: (id) => { timers.push({ cleared: id }); },
  };
  loadScript("scripts/live-themes.js", sandbox);
  return { document, settingsButton, session, customEvents, dispatched, saved, timers, Appearance, I18n: i18n, sandbox, api: sandbox.StartupTrackerLiveThemes, setTranslated: (value) => { translated = value; } };
}

test("app dialogs serialize, trap focus, cancel safely and restore focus", async () => {
  const browser = loadDialog();
  browser.settingsButton.focus();
  const confirm = browser.dialog.confirm("Delete this startup?", { title: "Confirm delete", danger: true });
  const alert = browser.dialog.alert("The import finished.");
  await waitFor(() => browser.document.querySelector(".modal-overlay"));
  const first = browser.document.querySelector(".modal-overlay");
  assert.equal(first.querySelector("#appDialogTitle").textContent, "Confirm delete");
  assert.equal(first.querySelector("#appDialogMessage").textContent, "Delete this startup?");
  const buttons = first.querySelectorAll("button");
  assert.equal(buttons.length, 2);
  assert.equal(browser.document.activeElement, buttons[0], "a dangerous dialog focuses its safe cancel button");
  assert.equal(buttons[1].className, "danger-button");

  const tab = browser.rootEvents.emit("keydown", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(browser.document.activeElement, buttons[1]);
  const shiftTab = browser.rootEvents.emit("keydown", { key: "Tab", shiftKey: true });
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(browser.document.activeElement, buttons[0]);
  const escape = browser.rootEvents.emit("keydown", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(escape.propagationStopped, true);
  assert.equal(await confirm, false);

  await waitFor(() => browser.document.querySelector(".modal-overlay")?.querySelector("#appDialogMessage")?.textContent === "The import finished.");
  const second = browser.document.querySelector(".modal-overlay");
  assert.equal(second.querySelector("#appDialogTitle").textContent, "Field Notes");
  assert.equal(browser.rootEvents.count("keydown"), 1, "only the next dialog keeps a key listener");
  assert.equal(second.querySelectorAll("button").length, 1, "an alert has no cancel button");
  await second.dispatch("click", { target: second.querySelector("[data-dialog-answer=yes]") });
  assert.equal(await alert, undefined);
  assert.equal(browser.document.querySelector(".modal-overlay"), null);
  assert.equal(browser.document.activeElement, browser.settingsButton);
});

test("app dialog answers on backdrop or button clicks and treats alert escape as dismissal", async () => {
  const browser = loadDialog();
  const backdropResult = browser.dialog.confirm("Back out?");
  await waitFor(() => browser.document.querySelector(".modal-overlay"));
  const backdrop = browser.document.querySelector(".modal-overlay");
  await backdrop.dispatch("mousedown", { target: backdrop });
  assert.equal(await backdropResult, false);

  const confirmResult = browser.dialog.confirm("Continue?");
  await waitFor(() => browser.document.querySelector(".modal-overlay"));
  await browser.document.querySelector(".modal-overlay").dispatch("click", { target: browser.document.querySelector("[data-dialog-answer=yes]") });
  assert.equal(await confirmResult, true);

  const alertResult = browser.dialog.alert("Notice");
  await waitFor(() => browser.document.querySelector(".modal-overlay"));
  browser.rootEvents.emit("keydown", { key: "Escape" });
  assert.equal(await alertResult, undefined);
});

test("app dialog opens inside the modal dialog that asked, so it is not hidden behind it", async () => {
  const browser = loadDialog();
  const modal = browser.document.createElement("dialog");
  modal.open = true;
  const button = browser.document.createElement("button");
  modal.append(button);
  browser.document.body.append(modal);
  button.focus();
  const answer = browser.dialog.confirm("Replace everything?");
  await waitFor(() => browser.document.querySelector(".modal-overlay"));
  const overlay = browser.document.querySelector(".modal-overlay");
  assert.equal(overlay.parentElement, modal);
  await overlay.dispatch("click", { target: overlay.querySelector("[data-dialog-answer=yes]") });
  assert.equal(await answer, true);
});

test("live theme bar previews and saves choices in order, supports keys and restores the Settings focus", async () => {
  const saves = [];
  const deferred = [];
  const browser = loadLiveThemes({
    save: (value) => new Promise((resolve, reject) => { saves.push(value); deferred.push({ resolve, reject }); }),
  });
  await new Promise(setImmediate);
  const notices = [];
  browser.api.subscribe((open) => notices.push(open));
  const throwingUnsubscriber = browser.api.subscribe(() => { throw new Error("listener failed"); });
  const bar = browser.api.open();
  assert.equal(browser.api.isOpen(), true);
  assert.equal(browser.api.isBarOpen(bar), true);
  assert.equal(browser.session.get(browser.api.SESSION_KEY), "1");
  assert.equal(browser.document.documentElement.classList.contains("live-themes-on"), true);
  assert.deepEqual(notices, [true]);
  assert.equal(browser.dispatched.at(-1).detail.open, true);
  const themeButtons = bar.querySelectorAll("[data-live-theme]");
  assert.deepEqual(themeButtons.map((button) => button.textContent), ["STU", "NOI", "ROS"]);
  assert.equal(browser.document.activeElement.dataset.liveTheme, "studio");
  assert.equal(themeButtons[0].getAttribute("aria-pressed"), "true");

  bar.dispatch("keydown", { key: "ArrowRight" });
  assert.equal(browser.document.activeElement.dataset.liveTheme, "noir");
  bar.dispatch("keydown", { key: "End" });
  assert.equal(browser.document.activeElement.dataset.liveTheme, "rose");
  bar.dispatch("keydown", { key: "Home" });
  assert.equal(browser.document.activeElement.dataset.liveTheme, "studio");

  browser.setTranslated(true);
  browser.api.sync();
  assert.equal(bar.querySelector('[data-live-theme="noir"]').getAttribute("aria-label"), "Try the noir theme");
  assert.equal(bar.querySelector('[data-live-theme="noir"]').dataset.name, "noir");

  await bar.dispatch("click", { target: bar.querySelector('[data-live-theme="noir"]') });
  await waitFor(() => saves.length === 1);
  await bar.dispatch("click", { target: bar.querySelector('[data-live-theme="rose"]') });
  await new Promise(setImmediate);
  assert.equal(browser.Appearance.get().theme, "rose", "the preview changes immediately");
  assert.equal(saves.length, 1, "the second settings write waits for the first");
  assert.equal(bar.querySelector('[data-live-theme="rose"]').getAttribute("aria-pressed"), "true");
  assert.equal(bar.querySelector('[data-live-theme="rose"]').classList.contains("show-name"), true);
  deferred[0].reject(new Error("settings offline"));
  await waitFor(() => saves.length === 2);
  assert.deepEqual(saves.map((value) => value.appearance.theme), ["noir", "rose"]);
  assert.deepEqual(JSON.parse(JSON.stringify(saves[0])), { appearance: { mode: "dark", theme: "noir" } });
  deferred[1].resolve({});

  const close = bar.querySelector(".live-theme-bar-close");
  await bar.dispatch("click", { target: close });
  assert.equal(browser.api.isOpen(), false);
  assert.equal(bar.isConnected, false);
  assert.equal(browser.session.has(browser.api.SESSION_KEY), false);
  assert.equal(browser.document.documentElement.classList.contains("live-themes-on"), false);
  assert.equal(browser.document.activeElement, browser.settingsButton);
  assert.deepEqual(notices, [true, false]);
  throwingUnsubscriber();
  assert.equal(browser.api.toggle(), true);
  browser.api.close();
});

test("live theme restoration tolerates blocked session storage and close-key shortcuts", async () => {
  const browser = loadLiveThemes({ sessionValue: "1" });
  await waitFor(() => browser.api.isOpen());
  assert.equal(browser.document.activeElement, null, "restoring does not steal focus");
  browser.api.close();

  const blocked = loadLiveThemes();
  blocked.sandbox.sessionStorage.setItem = () => { throw new Error("blocked"); };
  blocked.api.open();
  assert.equal(blocked.api.isOpen(), true, "blocked storage does not block the current page");
  const bar = blocked.document.querySelector(".live-theme-bar");
  const escape = await bar.dispatch("keydown", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(blocked.api.isOpen(), false);
});
