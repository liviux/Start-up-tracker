"use strict";

// Run the real browser script in a small DOM-shaped VM so its interactions
// contribute coverage under the original absolute filename.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Taxonomy = require("../public/js/taxonomy-model.js");

const filename = path.resolve(__dirname, "../public/js/taxonomy-picker.js");
const source = fs.readFileSync(filename, "utf8");
const nodes = [
  { id: "mk.robotics", section: "mk", level: "category", name: "Robotics", description: "Robotics companies", order: 1 },
  { id: "mk.robotics.hardware", section: "mk", level: "subcategory", parentId: "mk.robotics", name: "Hardware", order: 1 },
  { id: "mk.robotics.hardware.robot", section: "mk", level: "type", parentId: "mk.robotics.hardware", name: "Robot", order: 1 },
  { id: "mk.robotics.software", section: "mk", level: "subcategory", parentId: "mk.robotics", name: "Software", order: 2 },
  { id: "mk.robotics.software.platform", section: "mk", level: "type", parentId: "mk.robotics.software", name: "Platform", order: 1 },
  { id: "mk.hidden", section: "mk", level: "category", name: "Hidden", description: "Disabled category", order: 2 },
  { id: "po.programs", section: "po", level: "category", name: "Programs", description: "Support programs", order: 1 },
];

class TestNode {
  constructor() { this.parentNode = null; }
}

class TestEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.bubbles = Boolean(options.bubbles);
    this.defaultPrevented = false;
  }
  preventDefault() { this.defaultPrevented = true; }
}

class TestElement extends TestNode {
  constructor(tagName) {
    super();
    this.tagName = tagName;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.className = "";
    this.id = "";
    this.type = "";
    this.checked = false;
    this.value = "";
    this.placeholder = "";
    this.autocomplete = "";
    this.title = "";
    this.focused = false;
    this._textContent = "";
    this.classList = { add: (...names) => {
      this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(" ");
    } };
  }
  get textContent() {
    return this._textContent + this.children.map((child) => child instanceof TestNode ? child.textContent : child).join("");
  }
  set textContent(value) { this._textContent = String(value); this.children = []; }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name === "type") this.type = String(value);
    if (name === "title") this.title = String(value);
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  dispatch(type, properties = {}) {
    const event = Object.assign(new TestEvent(type), properties);
    this.dispatchEvent(event);
    return event;
  }
  dispatchEvent(event) {
    event.target = this;
    event.currentTarget = this;
    for (const listener of this.listeners[event.type] || []) listener(event);
    return !event.defaultPrevented;
  }
  append(...children) {
    for (const child of children) {
      this.children.push(child);
      if (child instanceof TestNode) child.parentNode = this;
    }
  }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  focus() { this.focused = true; }
}

function elements(root) {
  return [root, ...root.children.filter((child) => child instanceof TestNode).flatMap(elements)];
}

function byClass(root, name) {
  return elements(root).find((element) => element.className.split(/\s+/).includes(name));
}

function checkbox(root, nodeId) {
  return elements(root).find((element) => element.tagName === "input" && element.type === "checkbox" && element.id.endsWith(`-${nodeId}`));
}

function setup() {
  Taxonomy.setNodes(nodes);
  Taxonomy.setEnabled({ enabled: nodes.filter((node) => node.id !== "mk.hidden").map((node) => node.id) });
  const window = {
    StartupTrackerTaxonomy: Taxonomy,
    StartupTrackerI18n: { t: (key, values = {}) => values.name ? `${key}:${values.name}` : key },
  };
  const document = { createElement: (tagName) => new TestElement(tagName) };
  const context = { window, document, Node: TestNode, Event: TestEvent, console: { error() {} } };
  vm.runInNewContext(source, context, { filename });
  return { Picker: window.StartupTrackerTaxonomyPicker, holder: new TestElement("div") };
}

test("the picker filters its tree, searches, and emits normalized choices", () => {
  const { Picker, holder } = setup();
  const changes = [];
  const events = [];
  holder.addEventListener("input", () => events.push("input"));
  holder.addEventListener("change", () => events.push("change"));
  const picker = Picker.create(holder, {
    section: "mk",
    label: "Pick categories",
    value: ["mk.robotics.hardware.robot", "old.category"],
    onChange: (value) => changes.push(value),
  });

  assert.equal(holder.attributes.role, "group");
  assert.equal(holder.attributes["aria-label"], "Pick categories");
  assert.deepEqual(picker.getValue(), ["mk.robotics.hardware.robot", "mk.robotics.hardware", "mk.robotics", "old.category"]);
  assert.equal(checkbox(holder, "mk.hidden"), undefined, "disabled categories are omitted from the tree");
  assert.equal(checkbox(holder, "mk.robotics.hardware.robot").checked, true);
  assert.match(byClass(holder, "taxonomy-chip-name").textContent, /Robotics > Hardware > Robot/);

  const search = byClass(holder, "taxonomy-picker-search");
  search.value = "hardware";
  search.dispatch("input");
  assert.ok(checkbox(holder, "mk.robotics.hardware.robot"), "search expands matching ancestors");
  assert.equal(checkbox(holder, "mk.robotics.software.platform"), undefined, "non-matching branches are filtered");
  const enter = search.dispatch("keydown", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);

  search.value = "no matching category";
  search.dispatch("input");
  assert.equal(byClass(holder, "taxonomy-picker-empty").textContent, "taxonomy.noMatches");
  search.value = "";
  search.dispatch("input");
  const softwareToggle = elements(holder).find((element) => element.className === "taxonomy-node-toggle" && element.attributes["aria-label"] === "taxonomy.expand:Software");
  softwareToggle.dispatch("click");

  const platform = checkbox(holder, "mk.robotics.software.platform");
  platform.checked = true;
  platform.dispatch("change");
  const expected = ["mk.robotics.hardware.robot", "mk.robotics.hardware", "mk.robotics", "old.category", "mk.robotics.software.platform", "mk.robotics.software"];
  assert.deepEqual(picker.getValue(), expected);
  assert.deepEqual(changes[0], expected);
  changes[0].pop();
  assert.deepEqual(picker.getValue(), expected, "onChange receives a copy");

  const robotics = checkbox(holder, "mk.robotics");
  robotics.checked = false;
  robotics.dispatch("change");
  assert.deepEqual(picker.getValue(), ["old.category"], "turning off a branch removes its descendants but keeps unknown values");
  assert.deepEqual(events, ["input", "change", "input", "change"]);
});

test("chips flag disabled and unknown values, change primary, and remove picks", () => {
  const { Picker, holder } = setup();
  const picker = Picker.create(holder, {
    section: "mk",
    value: ["mk.robotics.hardware.robot", "mk.hidden", "old.category"],
  });
  const chips = byClass(holder, "taxonomy-picker-chips");
  assert.ok(elements(chips).some((element) => element.className.includes("is-flagged") && element.textContent.includes("taxonomy.disabled")));
  assert.ok(elements(chips).some((element) => element.className.includes("is-flagged") && element.textContent.includes("taxonomy.unknown")));

  const oldChip = elements(chips).find((element) => element.tagName === "li" && element.textContent.includes("old.category"));
  byClass(oldChip, "taxonomy-chip-action").dispatch("click");
  assert.deepEqual(picker.getValue(), ["old.category", "mk.robotics.hardware.robot", "mk.robotics.hardware", "mk.robotics", "mk.hidden"]);

  const disabledChip = elements(chips).find((element) => element.tagName === "li" && element.textContent.includes("taxonomy.disabled"));
  byClass(disabledChip, "taxonomy-chip-remove").dispatch("click");
  assert.deepEqual(picker.getValue(), ["old.category", "mk.robotics.hardware.robot", "mk.robotics.hardware", "mk.robotics"]);
  const primaryChip = elements(chips).find((element) => element.tagName === "li" && element.className.includes("is-primary"));
  byClass(primaryChip, "taxonomy-chip-remove").dispatch("click");
  assert.deepEqual(picker.getValue(), ["mk.robotics.hardware.robot", "mk.robotics.hardware", "mk.robotics"]);
});

test("a no-primary picker shows its empty label and supports updates, sections and focus", () => {
  const { Picker, holder } = setup();
  const picker = Picker.create(holder, { section: "mk", primary: false, emptyText: "All categories" });
  assert.equal(byClass(holder, "taxonomy-chip-empty").textContent, "All categories");

  picker.setValue(["mk.robotics.hardware.robot"]);
  const chip = byClass(holder, "taxonomy-chip");
  assert.equal(byClass(chip, "taxonomy-chip-primary"), undefined);
  assert.equal(byClass(chip, "taxonomy-chip-action"), undefined);
  const search = byClass(holder, "taxonomy-picker-search");
  search.value = "robot";
  search.dispatch("input");
  picker.setValue(["mk.robotics"]);
  assert.equal(search.value, "", "setting a value clears the search");

  picker.setSection("po");
  assert.ok(checkbox(holder, "po.programs"));
  assert.equal(checkbox(holder, "mk.robotics"), undefined);
  picker.refresh();
  picker.focus();
  assert.equal(search.focused, true);
});

test("the browser entry reports when its required models are missing", () => {
  const errors = [];
  const context = { window: {}, console: { error: (message) => errors.push(message) } };
  vm.runInNewContext(source, context, { filename });
  assert.match(errors[0], /needs taxonomy-model\.js and i18n\.js first/);
  assert.equal(context.window.StartupTrackerTaxonomyPicker, undefined);
});
