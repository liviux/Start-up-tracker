"use strict";

// Exercise record-window's browser event handlers with a small DOM surface.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Fields = require("../public/js/fields.js");
const I18n = require("../public/js/i18n.js");

const content = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "content", "fields", `${name}.json`), "utf8"));
Fields.setRegistry({ common: content("common"), mk: content("mk"), po: content("po"), fu: content("fu") });
I18n.setStrings(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "content", "i18n", "en.json"), "utf8")));

class Element {
  constructor(tagName = "div", dataset = {}) {
    this.tagName = tagName;
    this.dataset = dataset;
    this.attributes = {};
    this.listeners = new Map();
    this.children = [];
    this.hidden = false;
    this.innerHTML = "";
    this.textContent = "";
    this.value = "";
    this.tabIndex = -1;
    this.parentElement = null;
    const classes = new Set();
    this.classList = {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const add = force === undefined ? !classes.has(name) : force;
        if (add) classes.add(name);
        else classes.delete(name);
        return add;
      },
    };
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() { this.ownerDocument.activeElement = this; }
  getClientRects() { return [this]; }
  matches(selector) {
    return selector.split(",").some((part) => {
      const query = part.trim();
      if (query === this.tagName) return true;
      if (query === "[role=tab]") return this.getAttribute("role") === "tab";
      const data = query.match(/^\[data-([\w-]+)(?:=['"]([^'"]*)['"])?\]$/);
      if (data) {
        const key = data[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
        return Object.hasOwn(this.dataset, key) && (data[2] === undefined || String(this.dataset[key]) === data[2]);
      }
      return false;
    });
  }

  closest(selector) {
    for (let element = this; element; element = element.parentElement) if (element.matches(selector)) return element;
    return null;
  }

  querySelector(selector) { return this.selectors?.get(selector) || null; }
  querySelectorAll(selector) { return this.selectorLists?.get(selector) || []; }

  fire(type, target, extra = {}) {
    const event = {
      type,
      target,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...extra,
    };
    for (const listener of this.listeners.get(type) || []) listener(event);
    return event;
  }
}

function browserWindow({ hooks = {}, dialog = null, globals = {} } = {}) {
  const document = { activeElement: null };
  const overlay = new Element();
  overlay.ownerDocument = document;
  const card = new Element();
  const body = new Element();
  const sections = new Element("span");
  const title = new Element("h2");
  const state = new Element("span");
  const save = new Element("button", { rwSave: "" });
  const remove = new Element("button", { rwDelete: "" });
  const showInList = new Element("button", { rwShowInList: "" });
  const close = new Element("button", { rwClose: "" });
  const panes = Object.fromEntries(["overview", "edit", "details", "links", "history"].map((id) => [id, new Element("section", { rwPane: id })]));
  const tabs = Object.fromEntries(["overview", "edit", "details", "links", "history"].map((id) => {
    const tab = new Element("button", { rwTab: id });
    tab.setAttribute("role", "tab");
    return [id, tab];
  }));
  const preview = new Element();
  const selectors = new Map([
    [".record-window-card", card], [".record-window-body", body], ["[data-rw-section]", sections],
    ["#recordWindowTitle", title], ["[data-rw-state]", state], ["[data-rw-save]", save],
    ["[data-rw-delete]", remove], ["[data-rw-show-in-list]", showInList],
    ["[data-rw-close]", close], ["[data-rw-notes-preview]", preview],
  ]);
  for (const [id, element] of Object.entries(panes)) selectors.set(`[data-rw-pane="${id}"]`, element);
  for (const [id, element] of Object.entries(tabs)) selectors.set(`[data-rw-tab="${id}"]`, element);
  for (const element of selectors.values()) element.ownerDocument = document;
  overlay.selectors = selectors;
  overlay.selectorLists = new Map([["[data-rw-pane]", Object.values(panes)]]);
  document.getElementById = (id) => id === "recordWindow" ? overlay : null;

  const context = {
    document,
    localStorage: { getItem: () => "folded", setItem() {} },
    StartupTrackerFields: Fields,
    StartupTrackerI18n: I18n,
    StartupTrackerApi: { globalStorageKey: (key) => `startup-tracker-${key}` },
    StartupTrackerDialog: dialog,
    ...globals,
  };
  context.globalThis = context;
  const filename = path.join(__dirname, "..", "public", "js", "record-window.js");
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });

  let onCloseCount = 0;
  context.StartupTrackerRecordWindow.configure({
    renderMarkdown: (text) => `<p>preview: ${text}</p>`,
    onClose: () => onCloseCount++,
    ...hooks,
  });
  return {
    window: context.StartupTrackerRecordWindow,
    overlay,
    panes,
    tabs,
    notes: Object.assign(new Element("textarea", { rwNotes: "" }), { ownerDocument: document }),
    preview,
    state,
    save,
    remove,
    showInList,
    close,
    fire: (type, target, extra) => overlay.fire(type, target, extra),
    isOpen: () => !overlay.hidden && overlay.classList.contains("open"),
    get onCloseCount() { return onCloseCount; },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("tabs, live notes preview and Save use the edited browser copy", async () => {
  let saved;
  const browser = browserWindow({ hooks: { save: (change) => { saved = change; return true; } } });
  const original = { id: "mk-1", name: "Launch", notes: "Before" };
  await browser.window.open({ section: "mk", record: original });

  assert.equal(browser.tabs.overview.getAttribute("aria-selected"), "true");
  browser.fire("click", browser.tabs.edit);
  assert.equal(browser.tabs.edit.getAttribute("aria-selected"), "true");
  assert.equal(browser.panes.edit.hidden, false);
  assert.match(browser.panes.edit.innerHTML, /data-rw-notes/);

  browser.notes.value = "After";
  browser.fire("input", browser.notes);
  assert.equal(browser.window.state().dirty, true);
  assert.equal(browser.preview.innerHTML, "<p>preview: After</p>");
  browser.fire("click", browser.save);

  assert.equal(saved.section, "mk");
  assert.equal(saved.draft, false);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.record)), { id: "mk-1", name: "Launch", notes: "After", customFields: [] });
  assert.equal(original.notes, "Before", "editing the window never mutates the caller's record");
  assert.equal(browser.window.state(), null);
  assert.equal(browser.onCloseCount, 1);
});

test("Escape asks before discarding, and declining keeps the edit open", async () => {
  const answers = [false, true];
  let confirms = 0;
  const browser = browserWindow({ dialog: { confirm: () => { confirms++; return Promise.resolve(answers.shift()); } } });
  await browser.window.open({ section: "mk", record: { id: "mk-2", name: "Campaign", notes: "Before" }, tab: "edit" });
  browser.notes.value = "Unsaved";
  browser.fire("input", browser.notes);

  browser.fire("keydown", browser.notes, { key: "Escape" });
  await tick();
  assert.equal(confirms, 1);
  assert.equal(browser.isOpen(), true);
  assert.equal(browser.window.state().dirty, true);

  browser.fire("click", browser.close);
  await tick();
  assert.equal(confirms, 2);
  assert.equal(browser.isOpen(), false);
  assert.equal(browser.window.state(), null);
  assert.equal(browser.onCloseCount, 1);
});

test("keyboard tabs render history and links for the selected record", async () => {
  const calls = [];
  const browser = browserWindow({ hooks: {
    renderHistory: (_pane, section, id) => calls.push(["history", section, id]),
    renderLinks: (_pane, section, id) => calls.push(["links", section, id]),
  } });
  await browser.window.open({ section: "mk", record: { id: "mk-3", name: "Launch" } });
  const event = browser.fire("keydown", browser.tabs.overview, { key: "End" });
  assert.equal(event.defaultPrevented, true);
  assert.equal(browser.window.state().tab, "history");
  assert.deepEqual(calls.at(-1), ["history", "mk", "mk-3"]);
  browser.fire("keydown", browser.tabs.history, { key: "ArrowLeft" });
  assert.equal(browser.window.state().tab, "links");
  assert.deepEqual(calls.at(-1), ["links", "mk", "mk-3"]);
});

test("deleting and showing a record in the list honor the callbacks", async () => {
  const calls = [];
  const browser = browserWindow({ hooks: {
    remove: ({ section, record }) => { calls.push(["remove", section, record.id]); return true; },
    showInList: (section, id) => calls.push(["show", section, id]),
  } });
  await browser.window.open({ section: "mk", record: { id: "mk-4", name: "Launch" } });
  browser.fire("click", browser.showInList);
  await tick();
  assert.deepEqual(calls, [["show", "mk", "mk-4"]]);
  assert.equal(browser.isOpen(), false);

  await browser.window.open({ section: "mk", record: { id: "mk-5", name: "Launch" } });
  browser.fire("click", browser.remove);
  await tick();
  assert.deepEqual(calls.at(-1), ["remove", "mk", "mk-5"]);
  assert.equal(browser.isOpen(), false);
});

test("custom rows can be added and removed before saving", async () => {
  const browser = browserWindow();
  await browser.window.open({ section: "mk", record: { id: "mk-6", name: "Launch", customFields: [{ label: "Source", value: "Event" }] }, tab: "details" });
  const add = new Element("button", { rwCustomAdd: "" });
  browser.fire("click", add);
  assert.match(browser.panes.details.innerHTML, /data-rw-custom="1"/);
  const remove = new Element("button", { rwCustomRemove: "0" });
  browser.fire("click", remove);
  assert.doesNotMatch(browser.panes.details.innerHTML, /value="Source"/);
  assert.equal(browser.window.state().dirty, true);
});

test("refresh replaces the record and a clean save closes without writing", async () => {
  let saves = 0;
  const browser = browserWindow({ hooks: { save: () => { saves++; return true; } } });
  await browser.window.open({ section: "mk", record: { id: "mk-7", name: "Before" }, tab: "edit" });
  browser.notes.value = "Unsaved";
  browser.fire("input", browser.notes);
  assert.equal(browser.window.state().dirty, true);
  browser.window.refresh({ id: "mk-7", name: "After", notes: "Restored" });
  assert.equal(browser.window.state().dirty, false);
  assert.match(browser.panes.edit.innerHTML, /Restored/);
  assert.equal(browser.window.save(), true);
  assert.equal(saves, 0);
  assert.equal(browser.isOpen(), false);
});

test("a draft requires a name and cannot yet show links or history", async () => {
  let saved;
  const browser = browserWindow({ hooks: { newId: () => "draft-1", save: (value) => { saved = value; return true; } } });
  await browser.window.open({ section: "mk", draft: {}, tab: "links" });
  assert.equal(browser.remove.hidden, true);
  assert.equal(browser.showInList.hidden, true);
  assert.match(browser.panes.links.innerHTML, /target first/i);
  browser.window.selectTab("history");
  assert.match(browser.panes.history.innerHTML, /target first/i);
  assert.equal(browser.window.save(), false);
  assert.equal(browser.window.state().tab, "details");
  assert.equal(saved, undefined);
});

test("unfinished timeline entries must be added or cancelled before saving", async () => {
  let saves = 0;
  const browser = browserWindow({ hooks: { save: () => { saves++; return true; } } });
  await browser.window.open({ section: "mk", record: { id: "mk-8", name: "Launch" }, tab: "details" });
  browser.fire("click", new Element("button", { rwEntryAdd: "timeline" }));
  assert.match(browser.panes.details.innerHTML, /data-rw-entry-form="timeline"/);
  assert.equal(browser.window.save(), false);
  assert.match(browser.state.textContent, /add or cancel/i);
  browser.fire("click", new Element("button", { rwEntryCancel: "timeline" }));
  assert.equal(browser.window.save(), true);
  assert.equal(saves, 0);
});

test("opening another record respects a declined discard confirmation", async () => {
  const browser = browserWindow({ dialog: { confirm: async () => false } });
  await browser.window.open({ section: "mk", record: { id: "mk-old", name: "Before" }, tab: "edit" });
  browser.notes.value = "Keep this";
  browser.fire("input", browser.notes);
  assert.equal(await browser.window.open({ section: "po", record: { id: "po-new", name: "Other" } }), false);
  assert.equal(browser.window.state().id, "mk-old");
  assert.equal(browser.window.state().dirty, true);
});

test("a refused delete leaves the record open", async () => {
  const browser = browserWindow({ hooks: { remove: async () => false } });
  await browser.window.open({ section: "mk", record: { id: "mk-9", name: "Launch" } });
  browser.fire("click", browser.remove);
  await tick();
  assert.equal(browser.isOpen(), true);
  assert.equal(browser.window.state().id, "mk-9");
});

test("copying a target ID reports clipboard success or failure", async () => {
  const copied = [];
  let reject = false;
  const browser = browserWindow({ globals: { navigator: { clipboard: { writeText: async (text) => {
    copied.push(text);
    if (reject) throw new Error("clipboard blocked");
  } } } } });
  await browser.window.open({ section: "mk", record: { id: "mk-copy", name: "Launch" } });
  const copy = new Element("button", { rwCopyId: "" });
  browser.fire("click", copy);
  await tick();
  assert.deepEqual(copied, ["mk-copy"]);
  assert.match(browser.state.textContent, /copied/i);
  reject = true;
  browser.fire("click", copy);
  await tick();
  assert.match(browser.state.textContent, /could not copy/i);
});
