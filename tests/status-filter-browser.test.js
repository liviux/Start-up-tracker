"use strict";

// Exercise the shared status filter's rendered controls and browser events.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Statuses = require("../public/js/status-model.js");

class Control {
  constructor({ dataset = {}, value = "", open = false, details = null } = {}) {
    this.dataset = dataset;
    this.value = value;
    this.open = open;
    this.details = details;
    this.listeners = {};
    this.attributes = {};
  }
  addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); }
  setAttribute(name, value) { this.attributes[name] = value; }
  closest(selector) { return selector === "details" ? this.details : null; }
  dispatch(name, event = {}) {
    for (const listener of this.listeners[name] || []) listener({ target: this, currentTarget: this, preventDefault() { this.defaultPrevented = true; }, ...event });
  }
}

function makeBar() {
  const details = new Control({ dataset: { groupId: "planned" }, open: true });
  const chevron = new Control({ details });
  const controls = {
    summaries: [new Control({ details })],
    chevrons: [chevron],
    actions: [new Control({ dataset: { statusGroupAction: "in_progress", value: "none" } })],
    boxes: [new Control({ value: "won" })],
    bulk: [new Control({ dataset: { statusFilterBulk: "all" } })],
    opened: [details],
    shell: new Control({ open: true }),
  };
  const selectors = {
    ".manager-focus-filter-group[open]": controls.opened,
    ".manager-focus-filter-summary": controls.summaries,
    ".manager-focus-filter-chevron-btn": controls.chevrons,
    "[data-status-group-action]": controls.actions,
    "[data-status-filter-option]": controls.boxes,
    "[data-status-filter-bulk]": controls.bulk,
  };
  const bar = {
    classes: [],
    classList: { add: (...classes) => bar.classes.push(...classes) },
    querySelector: () => controls.shell,
    querySelectorAll: (selector) => selectors[selector] || [],
    set innerHTML(value) { this.markup = value; },
  };
  return { bar, controls };
}

test("the status filter reports a missing browser dependency", (t) => {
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
  const filename = require.resolve("../public/js/status-filter.js");
  delete require.cache[filename];
  require(filename);
  assert.match(errors[0], /needs status-model\.js and i18n\.js first/);
  assert.equal(globalThis.window.StartupTrackerStatusFilter, undefined);
});

test("status filter renders unmapped statuses safely and wires group, checkbox, bulk and keyboard actions", (t) => {
  const statusConfig = JSON.parse(fs.readFileSync(path.join(__dirname, "../content/statuses.json"), "utf8"));
  Statuses.setConfig(statusConfig);
  const window = { StartupTrackerStatuses: Statuses, StartupTrackerI18n: { t: (key) => key } };
  const hadWindow = Object.hasOwn(globalThis, "window");
  const previousWindow = globalThis.window;
  t.after(() => {
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  });
  globalThis.window = window;
  const filename = require.resolve("../public/js/status-filter.js");
  delete require.cache[filename];
  require(filename);
  const Filter = window.StartupTrackerStatusFilter;
  const counts = new Map([["new", 3], ["won", 1], [Statuses.UNMAPPED, 2]]);
  const selection = new Set(["new"]);
  const { bar, controls } = makeBar();
  const changes = [];
  Filter.render(bar, { selection, counts, title: "Status <filter>", onChange: (next) => changes.push(next) });

  assert.deepEqual(bar.classes, ["manager-focus-grouped-bar", "status-filter"]);
  assert.match(bar.markup, /<span class="manager-focus-filter-shell-title">Status &lt;filter&gt;<\/span>/);
  assert.match(bar.markup, /data-group-id="unmapped"/);
  assert.match(bar.markup, /statusFilter.countLabel/);
  assert.match(bar.markup, /class="manager-focus-filter-shell" open/);
  assert.equal(Filter.filterGroups(counts).at(-1).id, Statuses.UNMAPPED);
  assert.equal(Filter.filterGroups(new Map()).length, 4, "Unmapped appears only when records need it");

  controls.summaries[0].dispatch("click", { target: { closest: () => null }, preventDefault() {} });
  assert.ok(changes.at(-1).has("new"), "clicking a group name selects the whole group");
  controls.actions[0].click = () => controls.actions[0].dispatch("click");
  controls.actions[0].click();
  assert.ok(!changes.at(-1).has("won"), "the group's None action clears its statuses");
  controls.boxes[0].dispatch("change");
  assert.ok(changes.at(-1).has("won"), "a status checkbox updates the selection");
  controls.bulk[0].dispatch("click");
  assert.equal(changes.at(-1).size, statusConfig.statuses.length + 1, "Select all includes unmapped records");

  let prevented = false;
  controls.chevrons[0].dispatch("keydown", { key: "Enter", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(controls.opened[0].open, false);
  assert.equal(controls.chevrons[0].attributes["aria-expanded"], "false");
  controls.opened[0].dispatch("toggle");
  assert.equal(controls.chevrons[0].attributes["aria-expanded"], "false");
});
