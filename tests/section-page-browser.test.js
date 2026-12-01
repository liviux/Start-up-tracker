"use strict";

// Exercise section-page's event handlers with isolated browser-like fixtures.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const I18n = require("../public/js/i18n.js");

const filename = path.resolve(__dirname, "../public/js/section-page.js");
const source = fs.readFileSync(filename, "utf8");
I18n.setStrings(JSON.parse(fs.readFileSync(path.resolve(__dirname, "../content/i18n/en.json"), "utf8")));

class Element {
  constructor(tagName = "div", dataset = {}, ownerDocument = null) {
    this.tagName = tagName.toLowerCase();
    this.dataset = { ...dataset };
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this.attributes = {};
    this.listeners = new Map();
    this.selectors = new Map();
    this.selectorLists = new Map();
    this.hidden = false;
    this.open = false;
    this.checked = false;
    this.value = "";
    this.innerHTML = "";
    this.textContent = "";
    this.scrollCount = 0;
    this.classes = new Set();
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name),
      toggle: (name, force) => {
        const add = force === undefined ? !this.classes.has(name) : force;
        if (add) this.classes.add(name);
        else this.classes.delete(name);
        return add;
      },
    };
    this.style = { setProperty() {} };
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  fire(type, target = this, extra = {}) {
    const event = {
      type,
      target,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      ...extra,
    };
    for (const listener of this.listeners.get(type) || []) listener(event);
    return event;
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() { this.scrollCount++; }
  matches(selector) {
    return selector.split(",").some((part) => {
      let query = part.trim();
      const checked = query.endsWith(":checked");
      if (checked) query = query.slice(0, -8);
      if (checked && !this.checked) return false;
      const tag = query.match(/^[a-z][\w-]*/i)?.[0];
      if (tag && tag.toLowerCase() !== this.tagName) return false;
      for (const name of query.match(/\.[\w-]+/g) || []) if (!this.classList.contains(name.slice(1))) return false;
      const id = query.match(/#([\w-]+)/)?.[1];
      if (id && this.getAttribute("id") !== id) return false;
      const attrs = [...query.matchAll(/\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]/g)];
      return attrs.every((match) => {
        const [, name, value] = match;
        const key = name.startsWith("data-") ? name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()) : name;
        const actual = name.startsWith("data-") ? this.dataset[key] : this.getAttribute(name);
        return actual !== undefined && actual !== null && (value === undefined || String(actual) === value);
      });
    });
  }

  closest(selector) {
    for (let element = this; element; element = element.parentElement) if (element.matches(selector)) return element;
    return null;
  }

  contains(target) {
    for (let element = target; element; element = element.parentElement) if (element === this) return true;
    return false;
  }

  querySelector(selector) { return this.selectors.get(selector) || null; }
  querySelectorAll(selector) { return this.selectorLists.get(selector) || []; }
}

function browserPage({ section = "mk", records = [], savedUi = {}, hooks = {} } = {}) {
  const document = new Element("document");
  document.activeElement = null;
  const page = new Element("section", { section }, document);
  const make = (tag, data = {}) => new Element(tag, data, document);
  const metrics = make("div");
  const focusList = make("div");
  const focusPages = make("nav");
  const focusDate = make("input", { spFocusDate: "" });
  const focusStatuses = make("div");
  const focusModes = ["on", "by"].map((mode) => {
    const button = make("button", { spFocusMode: mode });
    button.count = make("span");
    button.selectors.set(".tab-count", button.count);
    return button;
  });
  const focusStep = make("button", { spFocusStep: "1" });
  const focusToday = make("button", { spFocusToday: "" });
  const focusClear = make("button", { spFocusClear: "" });
  const search = make("input", { spSearch: "" });
  const viewSelect = make("select", { spView: "" });
  const prioritySelect = make("select", { spPriority: "" });
  const campaignSelect = make("select", { spCampaign: "" });
  const pageSizeSelect = make("select", { spPageSize: "" });
  const tableStatuses = make("div");
  const columnsSearch = make("input", { spColumnsSearch: "" });
  const nameColumn = make("input", { spColumn: "name" });
  nameColumn.checked = true;
  const ownerColumn = make("input", { spColumn: "field:owner" });
  const nameChoice = make("label", { spColumnLabel: "name" });
  const ownerChoice = make("label", { spColumnLabel: "owner" });
  const columnGroup = make("fieldset");
  columnGroup.selectorLists.set("[data-sp-column-label]", [nameChoice, ownerChoice]);
  const columnCount = make("span");
  const columnsHolder = make("div", { spColumns: "" });
  columnsHolder.selectors.set("summary .tab-count", columnCount);
  columnsHolder.selectorLists.set("[data-sp-column]", [nameColumn, ownerColumn]);
  const columnsMenu = make("details", { spColumnsMenu: "" });
  const columnsSummary = make("summary");
  columnsMenu.selectors.set("summary", columnsSummary);
  columnsSearch.parentElement = columnsMenu;
  const head = make("tr");
  const rowsBody = make("tbody");
  const table = make("table");
  table.parentElement = page;
  rowsBody.parentElement = table;
  const empty = make("div");
  const pages = make("nav");
  const formStatus = make("p");
  const controls = Object.fromEntries(["name", "organization", "link", "status", "priority", "nextAction", "nextActionDate", "nextActionTime", "campaignId", "tags"].map((name) => [name, make(name === "status" || name === "priority" || name === "campaignId" ? "select" : "input")]));
  Object.assign(controls, {
    name: Object.assign(controls.name, { value: "" }),
    status: Object.assign(controls.status, { value: "planned" }),
    priority: Object.assign(controls.priority, { value: "Medium" }),
  });
  const form = make("form", { spForm: "" });
  form.elements = controls;
  form.reset = () => {
    for (const [name, control] of Object.entries(controls)) control.value = ({ status: "planned", priority: "Medium" })[name] || "";
    form.fire("reset");
  };
  const addOpen = make("button", { spAddOpen: "" });
  const toggles = ["focus", "form", "table"].map((name) => {
    const button = make("button", { spToggle: name });
    button.setAttribute("aria-controls", `${section}${name[0].toUpperCase()}${name.slice(1)}Body`);
    return button;
  });
  const panelBodies = Object.fromEntries(["focus", "form", "table"].map((name) => {
    const body = make("div");
    if (name === "form") body.classList.add("collapsed");
    return [`#${section}${name[0].toUpperCase()}${name.slice(1)}Body`, body];
  }));
  const rowElements = new Map(records.map((record) => [record.id, make("tr", { spRow: record.id })]));
  const selectors = new Map([
    ["[data-sp-metrics]", metrics], ["[data-sp-focus-list]", focusList], ["[data-sp-focus-pages]", focusPages],
    ["[data-sp-focus-date]", focusDate], ["[data-sp-focus-statuses]", focusStatuses], ["[data-sp-search]", search],
    ["[data-sp-view]", viewSelect], ["[data-sp-priority]", prioritySelect], ["[data-sp-campaign]", campaignSelect],
    ["[data-sp-page-size]", pageSizeSelect], ["[data-sp-columns]", columnsHolder], ["[data-sp-columns-menu]", columnsMenu],
    ["[data-sp-columns-search]", columnsSearch], ["[data-sp-head]", head], ["[data-sp-rows]", rowsBody],
    ["[data-sp-statuses]", tableStatuses], ["[data-sp-empty]", empty], ["[data-sp-pages]", pages],
    ["[data-sp-form]", form], ["[data-sp-form-status]", formStatus],
    ["[data-sp-add-open]", addOpen], ["[data-sp-panel='table']", table],
    ...Object.entries(panelBodies),
  ]);
  page.selectors = selectors;
  page.querySelector = (selector) => {
    const match = selector.match(/^\[data-sp-row="([^"]+)"\]$/);
    return match ? rowElements.get(match[1]) || null : selectors.get(selector) || null;
  };
  const statusMap = new Map();
  const columnBoxes = [nameColumn, ownerColumn];
  page.querySelectorAll = (selector) => {
    if (selector === "[data-sp-focus-mode]") return focusModes;
    if (selector === "[data-sp-toggle]") return toggles;
    if (selector === "[data-sp-column]") return columnBoxes;
    if (selector === "[data-sp-column]:checked") return columnBoxes.filter((box) => box.checked);
    if (selector === "[data-sp-column-label]") return [nameChoice, ownerChoice];
    if (selector === ".sp-columns-group") return [columnGroup];
    return [];
  };
  page.contains = (element) => element.ownerDocument === document;

  const timers = [];
  const window = { setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; } };
  const context = { document, window, StartupTrackerI18n: I18n, setTimeout: window.setTimeout };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename });

  const opened = [];
  const added = [];
  let resets = 0;
  const data = records.slice();
  const campaigns = [{ id: "camp-1", name: "Spring launch" }];
  const statusSelection = {
    defaults: () => ["active", "planned", "done"],
    all: () => ["active", "planned", "done"],
    restore: (list) => list.slice(),
    matches: (selection, status) => selection.includes(status),
  };
  const hooksForStatus = {
    records: () => data,
    describe: (record) => {
      const status = record.status || "planned";
      return {
        id: record.id, name: record.name, organization: record.organization || "", link: record.link || "",
        categoryPath: record.categoryPath || "", categoryCount: record.categoryCount || 0, categoryFlag: record.categoryFlag || "",
        status, statusKey: status, statusGroup: status, statusRank: record.statusRank || 0,
        open: record.open !== false, waiting: Boolean(record.waiting), priority: record.priority || "Medium",
        nextActionDate: record.nextActionDate || "", nextActionTime: record.nextActionTime || "", nextAction: record.nextAction || "",
        campaignId: record.campaignId || "", campaignName: campaigns.find((campaign) => campaign.id === record.campaignId)?.name || "",
        owner: record.owner || "", tags: record.tags || [], value: record.value || { text: "", sort: -1 },
        search: [record.name, record.organization, record.search, record.nextAction, ...(record.tags || [])].filter(Boolean).join(" "),
        record,
      };
    },
    today: () => "2026-10-19",
    statusHtml: (status) => `<span>${status}</span>`,
    statusOptionsHtml: (selected) => `<option selected>${selected}</option>`,
    defaultStatus: () => "planned",
    formatDate: (date) => date,
    campaigns: () => campaigns,
    metrics: (all) => [{ label: "Targets", value: all.length }],
    matchesTabs: (record) => record.visible !== false,
    fieldColumns: () => [{ label: "Details", columns: [{ id: "field:owner", label: "Owner" }] }],
    fieldText: (record, id) => String(record[id] || ""),
    fieldSort: (record, id) => record[id],
    statusSelection,
    statusFilter: { render: (holder, config) => { if (holder) statusMap.set(holder, config); } },
    loadUi: () => JSON.parse(JSON.stringify(savedUi)),
    saveUi: (ui) => { savedUi = JSON.parse(JSON.stringify(ui)); },
    open: (id) => opened.push(id),
    add: (values, options) => {
      added.push(JSON.parse(JSON.stringify({ values, options })));
      const record = { id: `added-${added.length}`, ...values };
      data.unshift(record);
      rowElements.set(record.id, make("tr", { spRow: record.id }));
      return record;
    },
    taxonomyValue: () => ["mk.content"],
    resetTaxonomy: () => { resets++; },
    defaultPageSize: () => 10,
    ...hooks,
  };
  let currentSavedUi = savedUi;
  // Hooks close over the fixture copy, so a saved preference loads on refresh.
  hooksForStatus.loadUi = () => JSON.parse(JSON.stringify(currentSavedUi));
  hooksForStatus.saveUi = (ui) => { currentSavedUi = JSON.parse(JSON.stringify(ui)); savedUi = currentSavedUi; };

  return {
    Page: context.StartupTrackerSectionPage,
    page,
    hooks: hooksForStatus,
    elements: { metrics, focusList, focusPages, focusDate, focusStatuses, focusModes, focusStep, focusToday, focusClear, search, viewSelect, prioritySelect, campaignSelect, pageSizeSelect, tableStatuses, columnsSearch, nameColumn, ownerColumn, nameChoice, ownerChoice, columnGroup, columnsHolder, columnsMenu, columnsSummary, head, rowsBody, empty, pages, form, formStatus, controls, addOpen, toggles, panelBodies },
    statusMap,
    opened,
    added,
    timers,
    get savedUi() { return currentSavedUi; },
    get resets() { return resets; },
    fireDocument: (type, target) => document.fire(type, target),
    target: (tag, dataset = {}) => make(tag, dataset),
  };
}

function rowIds(html) {
  return [...html.matchAll(/data-sp-row="([^"]+)"/g)].map((match) => match[1]);
}

function countInnerHTMLWrites(element) {
  let html = element.innerHTML;
  let writes = 0;
  Object.defineProperty(element, "innerHTML", {
    configurable: true,
    get: () => html,
    set: (value) => { writes++; html = value; },
  });
  return () => writes;
}

test("search, sorting, paging and picked columns update the table and saved view", () => {
  const records = Array.from({ length: 12 }, (_, index) => ({ id: `r${index}`, name: `Target ${String(index).padStart(2, "0")}`, owner: `Owner ${index}`, status: index % 2 ? "done" : "planned" }));
  const browser = browserPage({ section: "po", records });
  const view = browser.Page.create(browser.page, browser.hooks);
  view.render();

  assert.match(browser.elements.metrics.innerHTML, /12/);
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML).length, 10);
  assert.match(browser.elements.pages.innerHTML, /Showing 1-10 of 12/);
  browser.statusMap.get(browser.elements.tableStatuses).onChange(["done"]);
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML).length, 6);
  assert.equal(JSON.stringify(browser.statusMap.get(browser.elements.tableStatuses).selection), '["done"]', "a status choice refreshes its own menu");
  browser.statusMap.get(browser.elements.tableStatuses).onChange(["done", "planned"]);
  view.setDefaultPageSize(0);
  assert.equal(view.ui.pageSize, 10, "invalid defaults are ignored");
  view.setDefaultPageSize(20);
  view.render();
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML).length, 12);
  view.setDefaultPageSize(10);
  view.render();

  browser.elements.search.value = "Target 11";
  let statusFilterRenders = 0;
  const renderStatusFilter = browser.hooks.statusFilter.render;
  browser.hooks.statusFilter.render = (...args) => { statusFilterRenders++; renderStatusFilter(...args); };
  const watched = [browser.elements.viewSelect, browser.elements.prioritySelect, browser.elements.campaignSelect, browser.elements.pageSizeSelect, browser.elements.head, browser.elements.rowsBody, browser.elements.pages];
  const writeCounts = watched.map(countInnerHTMLWrites);
  browser.page.fire("input", browser.elements.search);
  assert.deepEqual(rowIds(browser.elements.rowsBody.innerHTML), ["r11"]);
  assert.equal(browser.savedUi.search, "Target 11");
  assert.equal(writeCounts.reduce((sum, count) => sum + count(), 0), 2, "search replaces only the table rows and pager");
  assert.equal(statusFilterRenders, 0, "search leaves the status filter and its open state alone");
  browser.elements.search.value = "";
  browser.page.fire("input", browser.elements.search);

  const sortByName = browser.target("button", { spSort: "name" });
  browser.page.fire("click", sortByName);
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML)[0], "r0");
  browser.page.fire("click", sortByName);
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML)[0], "r11");
  browser.page.fire("click", sortByName);
  assert.equal(view.ui.sort.column, "", "a third click restores the default order");

  browser.elements.ownerColumn.checked = true;
  browser.page.fire("change", browser.elements.ownerColumn);
  assert.match(browser.elements.head.innerHTML, /Owner/);
  assert.match(browser.elements.rowsBody.innerHTML, /class="sp-field"/);
  assert.match(browser.elements.rowsBody.innerHTML, /Owner 0/);
  browser.page.fire("click", browser.target("button", { spSort: "field:owner" }));
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML)[0], "r0", "text field columns sort by their displayed value");
  browser.page.fire("click", browser.target("button", { spColumnsReset: "" }));
  assert.doesNotMatch(browser.elements.head.innerHTML, /sp-col-field/);

  browser.elements.pageSizeSelect.value = "5";
  browser.page.fire("change", browser.elements.pageSizeSelect);
  assert.equal(rowIds(browser.elements.rowsBody.innerHTML).length, 5);
  view.setDefaultPageSize(20);
  assert.equal(view.ui.pageSize, 5, "a user's picked page size wins over later defaults");
  browser.page.fire("click", browser.target("button", { spPage: "2" }));
  assert.equal(view.ui.page, 2);
  assert.equal(browser.savedUi.pageSizePicked, true);
  assert.equal(browser.savedUi.page, 2);
});

test("focus controls, keyboard opening and Show in list clear filters and highlight the target", () => {
  const today = "2026-10-19";
  const records = [
    { id: "past", name: "Past follow up", status: "planned", nextActionDate: "2026-10-18", priority: "High" },
    { id: "today", name: "Today follow up", status: "planned", nextActionDate: today, priority: "Medium" },
    { id: "tomorrow", name: "Tomorrow", status: "done", nextActionDate: "2026-10-20", priority: "Low" },
    ...Array.from({ length: 7 }, (_, index) => ({ id: `extra-${index}`, name: `Extra ${index}`, status: "planned", nextActionDate: "2026-10-18" })),
  ];
  const browser = browserPage({
    records,
    savedUi: { search: "no match", view: "high", priority: "Very High", campaign: "missing", statuses: ["done"], collapsed: { focus: false, form: true, table: true } },
  });
  const view = browser.Page.create(browser.page, browser.hooks);
  view.render();
  assert.deepEqual(rowIds(browser.elements.rowsBody.innerHTML), []);
  assert.match(browser.elements.focusList.innerHTML, /Past follow up/);
  assert.match(browser.elements.focusPages.innerHTML, /data-sp-focus-page="2"/);
  browser.page.fire("click", browser.target("button", { spFocusPage: "2" }));
  assert.equal(view.ui.focus.page, 2);
  assert.match(browser.elements.focusList.innerHTML, /Today follow up/);

  browser.page.fire("click", browser.elements.focusModes[0]);
  assert.equal(view.ui.focus.mode, "on");
  assert.match(browser.elements.focusList.innerHTML, /Today follow up/);
  assert.doesNotMatch(browser.elements.focusList.innerHTML, /Past follow up/);
  browser.statusMap.get(browser.elements.focusStatuses).onChange(["done"]);
  assert.doesNotMatch(browser.elements.focusList.innerHTML, /Today follow up/);
  browser.page.fire("click", browser.elements.focusToday);
  assert.equal(view.ui.focus.date, today);
  browser.elements.focusDate.value = "2026-10-20";
  browser.page.fire("change", browser.elements.focusDate);
  assert.equal(view.ui.focus.date, "2026-10-20");
  browser.page.fire("click", browser.elements.focusClear);
  assert.equal(view.ui.focus.date, "");
  browser.page.fire("click", browser.elements.focusStep);
  assert.equal(view.ui.focus.date, "2026-10-20");

  const keyboardEvent = browser.page.fire("keydown", browser.target("div", { spOpen: "today" }));
  assert.equal(keyboardEvent.defaultPrevented, false, "only focus cards open from Enter or Space");
  const card = browser.target("div", { spOpen: "today" });
  card.classList.add("sp-focus-item");
  assert.equal(browser.page.fire("keydown", card, { key: "Enter" }).defaultPrevented, true);
  assert.deepEqual(browser.opened, ["today"]);
  browser.page.fire("click", card);
  const rowClick = browser.target("tr", { spRow: "today" });
  browser.page.fire("click", rowClick);
  const externalLink = browser.target("a", { spExternal: "" });
  externalLink.parentElement = rowClick;
  browser.page.fire("click", externalLink);
  assert.deepEqual(browser.opened, ["today", "today", "today"], "keyboard, card and row open; an external link does not");

  browser.page.fire("click", browser.elements.toggles[2]);
  assert.equal(view.ui.collapsed.table, false, "Show in list expands the table again");
  assert.equal(browser.elements.panelBodies["#mkTableBody"].classList.contains("collapsed"), false);
  assert.equal(view.showRecord("today"), true);
  assert.ok(rowIds(browser.elements.rowsBody.innerHTML).includes("today"));
  assert.equal(view.ui.search, "");
  assert.equal(view.ui.view, "all");
  assert.equal(view.ui.priority, "all");
  const row = browser.page.querySelector('[data-sp-row="today"]');
  assert.equal(row.classList.contains("highlighted-target-row"), true);
  assert.equal(row.scrollCount, 1);
  browser.timers.find((timer) => timer.delay === 3000).callback();
  assert.equal(row.classList.contains("highlighted-target-row"), false);

  browser.elements.ownerChoice.hidden = false;
  browser.elements.columnsSearch.value = "owner";
  browser.page.fire("input", browser.elements.columnsSearch);
  assert.equal(browser.elements.nameChoice.hidden, true);
  assert.equal(browser.elements.ownerChoice.hidden, false);
  browser.elements.columnsMenu.open = true;
  const escape = browser.page.fire("keydown", browser.elements.columnsSearch, { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(browser.elements.columnsMenu.open, false);
  assert.equal(browser.elements.columnsSummary.ownerDocument.activeElement, browser.elements.columnsSummary);
  browser.elements.columnsMenu.open = true;
  browser.fireDocument("click", browser.target("main"));
  assert.equal(browser.elements.columnsMenu.open, false);
});

test("the add form requires a name, normalizes its values and clears after adding", () => {
  const browser = browserPage();
  const view = browser.Page.create(browser.page, browser.hooks);
  view.render();

  const invalid = browser.elements.form.fire("submit");
  assert.equal(invalid.defaultPrevented, true);
  assert.ok(browser.elements.formStatus.textContent);
  assert.equal(browser.elements.controls.name.ownerDocument.activeElement, browser.elements.controls.name);
  assert.equal(browser.added.length, 0);

  browser.elements.controls.name.value = "  Spring grant  ";
  browser.elements.controls.organization.value = "  Example Fund  ";
  browser.elements.controls.link.value = " https://example.com/grant ";
  browser.elements.controls.status.value = "active";
  browser.elements.controls.priority.value = "High";
  browser.elements.controls.nextAction.value = "  Send an update  ";
  browser.elements.controls.nextActionDate.value = "2026-10-21";
  browser.elements.controls.nextActionTime.value = "09:30";
  browser.elements.controls.campaignId.value = "camp-1";
  browser.elements.controls.tags.value = " Launch, PARTNER, ,";
  browser.elements.form.fire("submit");

  assert.deepEqual(browser.added[0], {
    values: {
      name: "Spring grant", organization: "Example Fund", link: "https://example.com/grant", taxonomy: ["mk.content"],
      status: "active", priority: "High", nextAction: "Send an update", nextActionDate: "2026-10-21", nextActionTime: "09:30",
      campaignId: "camp-1", tags: ["launch", "partner"],
    },
    options: { openDetails: false },
  });
  assert.equal(browser.elements.controls.name.value, "");
  assert.equal(browser.elements.controls.priority.value, "Medium");
  assert.equal(browser.resets, 1);
  browser.timers.find((timer) => timer.delay === 0).callback();
  assert.equal(browser.resets, 2);

  browser.page.fire("click", browser.elements.addOpen);
  assert.equal(browser.added[1].options.openDetails, true, "Add and open details may start a draft without a name");
});
