"use strict";

// Exercise the option editor's browser events with a small DOM-shaped fixture.
const assert = require("node:assert/strict");
const test = require("node:test");
const Options = require("../public/js/options.js");
const LinkTypes = require("../public/js/link-types.js");

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.disabled = false;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "value") this.value = String(value);
  }
  addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  focus() { this.focused = true; }
  async click() {
    if (this.disabled) return;
    for (const listener of this.listeners.click || []) await listener({ target: this, currentTarget: this });
  }
  dispatch(name) {
    for (const listener of this.listeners[name] || []) listener({ target: this, currentTarget: this });
  }
  querySelector(selector) {
    if (selector !== ".options-editor-row:last-child input") return null;
    const table = descendants(this).find((node) => node.className === "options-editor-rows");
    return table?.children.at(-1)?.children.find((node) => node.tagName === "input") || null;
  }
}

function descendants(node) {
  return [node, ...node.children.filter((child) => child instanceof Element).flatMap(descendants)];
}

function byClass(node, className) {
  return descendants(node).find((child) => child.className.split(" ").includes(className));
}

function editorHarness({ fetch, confirm = async () => true }) {
  const document = { createElement: (tagName) => new Element(tagName) };
  const window = { StartupTrackerOptions: Options, StartupTrackerApi: { urls: { options: "/api/options" } }, StartupTrackerI18n: { t: (key) => key, has: () => false }, StartupTrackerLinkTypes: LinkTypes, StartupTrackerDialog: { confirm } };
  const previous = new Map(["document", "window", "Node", "fetch"].map((key) => [key, { present: Object.hasOwn(globalThis, key), value: globalThis[key] }]));
  Object.assign(globalThis, { document, window, Node: Element, fetch });
  const filename = require.resolve("../public/js/options-editor.js");
  delete require.cache[filename];
  require(filename);
  return {
    editor: window.StartupTrackerOptionsEditor,
    container: new Element("main"),
    cleanup() {
      for (const [key, entry] of previous) {
        if (entry.present) globalThis[key] = entry.value;
        else delete globalThis[key];
      }
    },
  };
}

function rows(section) {
  return byClass(section, "options-editor-rows").children;
}

function rowButtons(row) {
  return row.children.at(-1).children;
}

function actionButtons(section) {
  return byClass(section, "settings-row-actions").children;
}

test("the option editor reports a missing browser dependency", (t) => {
  const hadWindow = Object.hasOwn(globalThis, "window");
  const previousWindow = globalThis.window;
  const errors = [];
  const previousError = console.error;
  t.after(() => {
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
    console.error = previousError;
  });
  globalThis.window = {};
  console.error = (message) => errors.push(message);
  const filename = require.resolve("../public/js/options-editor.js");
  delete require.cache[filename];
  require(filename);
  assert.match(errors[0], /needs options\.js and i18n\.js first/);
  assert.equal(globalThis.window.StartupTrackerOptionsEditor, undefined);
});

test("the option editor moves, removes, validates and saves rows with generated ids", async (t) => {
  const defaults = { mediaTypes: [{ id: "logo", label: "Logo" }, { id: "screenshot", label: "Screenshot" }] };
  Options.setDefaults(defaults);
  Options.setStored({ mediaTypes: defaults.mediaTypes });
  const requests = [];
  const saved = [];
  const browser = editorHarness({ fetch: async (url, init) => {
    requests.push({ url, ...init, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ defaults, stored: { mediaTypes: requests.at(-1).body.lists.mediaTypes } }) };
  } });
  t.after(browser.cleanup);
  browser.editor.render(browser.container, ["mediaTypes"], { onSaved: (name) => saved.push(name) });
  const section = browser.container.children[0];
  assert.equal(section.dataset.optionsList, "mediaTypes");
  assert.deepEqual(rows(section).map((row) => row.children[1].value), ["Logo", "Screenshot"]);
  await rowButtons(rows(section)[1])[0].click();
  assert.deepEqual(rows(section).map((row) => row.children[1].value), ["Screenshot", "Logo"]);
  const first = rows(section)[0];
  first.children[1].value = "Screen capture";
  first.children[1].dispatch("input");
  await rowButtons(rows(section)[1])[2].click();
  assert.deepEqual(rows(section).map((row) => row.children[1].value), ["Screen capture"]);

  const [add, save] = actionButtons(section);
  await add.click();
  assert.equal(rows(section).length, 2);
  assert.equal(rows(section)[1].children[1].focused, true, "Add moves focus to the new label");
  await save.click();
  assert.equal(requests.length, 0, "an invalid list is rejected before the API call");
  assert.match(section.children.at(-1).textContent, /needs a label/);
  assert.match(section.children.at(-1).className, /is-error/);

  const added = rows(section)[1];
  added.children[1].value = "  Field note  ";
  added.children[1].dispatch("input");
  added.children[2].value = "New evidence type";
  added.children[2].dispatch("input");
  await actionButtons(section)[1].click();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/options");
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[0].cache, "no-store");
  assert.deepEqual(requests[0].body, {
    lists: { mediaTypes: [
      { id: "screenshot", label: "Screen capture" },
      { id: "field-note", label: "Field note", description: "New evidence type" },
    ] },
    origin: "ui",
  });
  assert.deepEqual(saved, ["mediaTypes"]);
  assert.equal(section.children.at(-1).textContent, "options.saved");
  assert.deepEqual(Options.list("mediaTypes").map((option) => option.id), ["screenshot", "field-note"]);
});

test("extra fields save and reset asks first, reports errors, then restores defaults", async (t) => {
  const defaults = {
    feedbackTypes: [{ id: "quote", label: "Quote", block: "person" }],
    researchGroups: [{ id: "general", label: "General", linkType: "other" }],
  };
  Options.setDefaults(defaults);
  Options.setStored({ ...defaults });
  const requests = [];
  const confirmations = [];
  const browser = editorHarness({ confirm: async (...args) => { confirmations.push(args); return true; }, fetch: async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (body.lists.researchGroups === null && requests.length === 2) {
      return { ok: false, status: 503, json: async () => ({ error: "Storage unavailable" }) };
    }
    const stored = { ...Options.LIST_NAMES.reduce((result, name) => {
      if (Options.isEdited(name)) result[name] = Options.list(name);
      return result;
    }, {}), ...body.lists };
    for (const [name, list] of Object.entries(stored)) if (list === null) delete stored[name];
    return { ok: true, status: 200, json: async () => ({ defaults, stored }) };
  } });
  t.after(browser.cleanup);
  browser.editor.render(browser.container, ["feedbackTypes", "researchGroups"]);
  const [feedback, research] = browser.container.children;
  const feedbackSelect = rows(feedback)[0].children[3];
  assert.ok(feedbackSelect.children.some((option) => option.value === "journey"));
  feedbackSelect.value = "journey";
  feedbackSelect.dispatch("change");
  const researchSelect = rows(research)[0].children[3];
  assert.ok(researchSelect.children.some((option) => option.value === "github"));
  researchSelect.value = "github";
  researchSelect.dispatch("change");
  await actionButtons(research)[1].click();
  assert.equal(requests[0].lists.researchGroups[0].linkType, "github");

  await actionButtons(research)[2].click();
  assert.equal(confirmations[0][1].danger, true);
  assert.deepEqual(requests[1].lists, { researchGroups: null });
  assert.equal(research.children.at(-1).textContent, "Storage unavailable");
  assert.match(research.children.at(-1).className, /is-error/);

  await actionButtons(research)[2].click();
  assert.deepEqual(requests[2].lists, { researchGroups: null });
  assert.equal(research.children.at(-1).textContent, "options.resetDone");
  assert.equal(Options.isEdited("researchGroups"), false);
  assert.deepEqual(Options.list("researchGroups"), defaults.researchGroups);
});
