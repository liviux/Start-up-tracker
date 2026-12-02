"use strict";

// Run the page's browser build against a small DOM fixture. This covers the
// rendered controls and their events without pulling in a browser dependency.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Company = require("../public/js/company-model.js");
const CompanyPage = require("../public/js/company-page.js");
const Recurrence = require("../public/js/company-recurrence.js");

const sourceFile = path.resolve(__dirname, "..", "public", "js", "company-page.js");
const source = fs.readFileSync(sourceFile, "utf8");
const SECRET = "RO-TEST-12345678";

function parseAttributes(text) {
  return Object.fromEntries([...text.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, value ?? ""]));
}

function decode(value) {
  return String(value).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

class Element {
  constructor(tag, attributes = {}, parentElement = null) {
    this.tagName = tag.toUpperCase();
    this.attributes = attributes;
    this.parentElement = parentElement;
    this.dataset = Object.fromEntries(Object.entries(attributes).filter(([key]) => key.startsWith("data-")).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), decode(value)]));
    this.type = attributes.type || tag;
    this.value = decode(attributes.value || "");
    this.checked = Object.hasOwn(attributes, "checked");
    this.readOnly = Object.hasOwn(attributes, "readonly");
    this.hidden = Object.hasOwn(attributes, "hidden");
    this.listeners = new Map();
    this.focused = false;
    this._innerHTML = "";
    this._textContent = "";
    this._elements = null;
    this.classes = new Set((attributes.class || "").split(/\s+/).filter(Boolean));
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      contains: (name) => this.classes.has(name),
    };
  }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) { this._innerHTML = value; this._elements = null; }
  get textContent() { return this._textContent || this.innerHTML.replace(/<[^>]*>/g, ""); }
  set textContent(value) { this._textContent = String(value); }
  get offsetHeight() { return 0; }

  elements() {
    if (this._elements) return this._elements;
    const elements = [];
    const stack = [this];
    const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
    for (const match of this.innerHTML.matchAll(/<(\/)?([a-z][\w-]*)\b([^<>]*)>/gi)) {
      const [, closing, rawTag, text] = match;
      const tag = rawTag.toLowerCase();
      if (closing) {
        const index = stack.map((entry) => entry.tagName.toLowerCase()).lastIndexOf(tag);
        if (index > 0) stack.length = index;
        continue;
      }
      const parent = stack.at(-1);
      const element = new Element(tag, parseAttributes(text), parent);
      const start = match.index + match[0].length;
      if (tag === "textarea") {
        const end = this.innerHTML.indexOf("</textarea>", start);
        if (end >= 0) element.value = decode(this.innerHTML.slice(start, end));
      }
      if (tag === "select") {
        const end = this.innerHTML.indexOf("</select>", start);
        const options = this.innerHTML.slice(start, end < 0 ? undefined : end);
        const selected = options.match(/<option\b([^>]*)selected(?:\s|>|\/)/i) || options.match(/<option\b([^>]*)>/i);
        if (selected) element.value = decode(parseAttributes(selected[1]).value || "");
      }
      elements.push(element);
      if (!voidTags.has(tag) && !text.endsWith("/")) stack.push(element);
    }
    this._elements = elements;
    return elements;
  }

  matches(selector) {
    return selector.split(",").some((part) => {
      const query = part.trim();
      const attribute = query.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
      if (attribute) return Object.hasOwn(this.attributes, attribute[1]) && (attribute[2] === undefined || decode(this.attributes[attribute[1]]) === attribute[2]);
      if (query.startsWith(".")) return this.classes.has(query.slice(1));
      if (query.startsWith("#")) return this.attributes.id === query.slice(1);
      return query.toUpperCase() === this.tagName;
    });
  }

  closest(selector) {
    for (let element = this; element; element = element.parentElement) if (element.matches(selector)) return element;
    return null;
  }

  querySelectorAll(selector) { return this.elements().filter((element) => element.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  async trigger(type, target = this, extra = {}) {
    const event = { target, key: "", defaultPrevented: false, stopPropagation() {}, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const listener of this.listeners.get(type) || []) await listener(event);
    return event;
  }

  focus() { this.focused = true; }
}

class Container extends Element {
  constructor() { super("div"); }
}

class Overlay extends Element {
  querySelector(selector) {
    if (selector === "[data-cw-form] input, [data-cw-form] select, [data-cw-form] textarea") {
      const form = super.querySelector("[data-cw-form]");
      return form?.querySelector("input") || form?.querySelector("select") || form?.querySelector("textarea") || null;
    }
    return super.querySelector(selector) || super.querySelector("[data-cw-form]")?.querySelector(selector) || null;
  }
}

function defaultTemplate() {
  return {
    id: "example-ltd",
    country: "EX",
    countryName: "Exampleland",
    entityType: "Ltd",
    nameLocal: "Example Ltd",
    nameEnglish: "Example Ltd",
    currency: "RON",
    disclaimer: "Not legal or tax advice.",
    conditions: [],
    sources: [],
    setupSteps: [],
    obligations: [],
    expenseCategories: [],
    profileFields: [
      { key: "legalName", label: "Legal name", description: "", example: "", group: "identity", type: "text", includeInDocument: true },
      { key: "taxId", label: "Tax ID", description: "", example: "", group: "identity", type: "text", sensitive: true, includeInDocument: false },
    ],
    documentTemplate: "Company {{legalName}} {{taxId}}",
  };
}

function richTemplate() {
  const template = defaultTemplate();
  template.verifiedOn = "2026-01-15";
  template.sources = [{ id: "official", title: "Official register", url: "https://example.com/register", verifiedOn: "2026-01-15" }];
  template.setupSteps = [
    { id: "register", title: { en: "Register the company", ro: "Înregistrează compania" }, description: "File the articles", authority: "Registry", sourceIds: ["official"], checkLocally: true, typicalCost: { amount: 100, currency: "RON", effectiveDate: "2026-01-15" }, dependsOn: [] },
    { id: "bank", title: "Open a bank account", description: "", authority: "", sourceIds: [], checkLocally: false, dependsOn: ["register"] },
  ];
  template.obligations = [
    { id: "annual-report", title: "Annual report", description: "File the annual report", authority: "Registry", frequency: "annual", due: { rule: "fixed-date", month: 3, day: 31 }, conditions: [], subdivisions: [], sourceIds: ["official"], checkLocally: false },
    { id: "event-report", title: "Report a board change", description: "", authority: "", frequency: "on-event", due: { rule: "relative-to-event", days: 14, event: "boardChange" }, conditions: [], subdivisions: [], sourceIds: [], checkLocally: true },
  ];
  template.conditions = [{ id: "vat", label: { en: "VAT registered", ro: "Înregistrat TVA" }, description: "VAT is active" }];
  template.subdivision = { label: { en: "Region", ro: "Regiune" }, required: true, options: [{ code: "EX-N", name: { en: "North", ro: "Nord" } }] };
  template.bilingual = { languages: ["en", "ro"] };
  template.people = { roles: [{ id: "director", label: { en: "Director", ro: "Director" }, description: "" }], fields: ["idNumber"] };
  template.expenseCategories = [{ id: "admin", label: { en: "Administration", ro: "Administrare" } }];
  template.profileFields = [
    { key: "legalName", label: { en: "Legal name", ro: "Nume legal" }, description: "", example: "", group: "identity", type: "text", includeInDocument: true },
    { key: "businessPurpose", label: "Business purpose", description: "", example: "", group: "identity", type: "textarea", includeInDocument: true },
    { key: "industry", label: "Industry", description: "", example: "", group: "operations", type: "select", options: [{ value: "software", label: "Software" }], includeInDocument: true },
    { key: "shareCapital", label: "Share capital", description: "", example: "", group: "operations", type: "money", includeInDocument: true },
    { key: "taxId", label: "Tax ID", description: "", example: "", group: "identity", type: "text", sensitive: true, includeInDocument: false },
  ];
  template.documentTemplate = "{{legalName}}: {{businessPurpose}} {{taxId}}\n{{people}}";
  return template;
}

function makePage(options = {}) {
  const {
    incorporated = false,
    copyText = async () => {},
    secrets = { fields: { taxId: SECRET } },
    listTemplates,
    loadTemplate,
    loadSecrets,
    saveSecrets,
    template: templateOption,
    profile,
    sections = {},
    confirm = async () => true,
    hooks: hookOverrides = {},
  } = options;
  const template = templateOption || defaultTemplate();
  const state = {
    companyProfile: profile || { templateId: template.id, incorporated, fields: { legalName: "Example Ltd" } },
    companySteps: [],
    companyObligations: [],
    companyDeadlines: [],
    companyExpenses: [],
    ...sections,
  };
  const container = new Container();
  const saves = [];
  const savedSecrets = [];
  const upserts = [];
  const removals = [];
  const templateChanges = [];
  const urgentCounts = [];
  const links = [];
  let secretLoads = 0;
  let pendingTimer;
  let uuid = 0;
  const document = {
    body: { children: [], append(element) { this.children.push(element); } },
    createElement: (tag) => new Overlay(tag),
  };
  const hooks = {
    t: (key, params = {}) => `${key}${Object.keys(params).length ? ` ${JSON.stringify(params)}` : ""}`,
    today: () => "2026-10-20",
    locale: () => "en",
    startupCurrency: () => "RON",
    sections: () => state,
    saveProfile: (profile, message) => { saves.push({ profile, message }); state.companyProfile = profile; },
    upsert: (section, record, message) => {
      upserts.push({ section, record, message });
      const records = state[section] || (state[section] = []);
      const index = records.findIndex((entry) => String(entry.id) === String(record.id));
      if (index < 0) records.push(record);
      else records[index] = record;
    },
    remove: (section, id, message) => {
      removals.push({ section, id, message });
      state[section] = (state[section] || []).filter((entry) => String(entry.id) !== String(id));
    },
    listTemplates: listTemplates || (async () => ({ templates: template.id ? [template] : [], ranking: null })),
    loadTemplate: loadTemplate || (async (id) => id === template.id ? template : null),
    loadSecrets: async () => { secretLoads++; return loadSecrets ? loadSecrets() : secrets; },
    saveSecrets: async (value) => { savedSecrets.push(structuredClone(value)); return saveSecrets ? saveSecrets(value) : value; },
    statusOptionsHtml: (selected) => ["new", "preparing", "completed"].map((id) => `<option value="${id}"${id === selected ? " selected" : ""}>${id}</option>`).join(""),
    statusBadgeHtml: (id) => `<span class="status">${id}</span>`,
    isDone: (status) => status === "completed",
    defaultStatus: () => "new",
    renderLinksPanel: (mount, kind, id, settings) => { links.push({ mount, kind, id, onChange: settings.onChange }); },
    renderMarkdown: (markdown) => `<p>${markdown}</p>`,
    copyText,
    formatDate: (date) => date,
    onTemplate: (value) => templateChanges.push(value),
    templatePicked: (value) => templateChanges.push(value),
    urgent: (count) => urgentCounts.push(count),
    ...hookOverrides,
  };
  const timers = [];
  const context = {
    StartupTrackerCompany: Company,
    StartupTrackerCompanyRecurrence: Recurrence,
    document,
    StartupTrackerDialog: { confirm },
    crypto: { randomUUID: () => `test-id-${++uuid}` },
    CSS: { escape: (value) => value },
    setTimeout: (callback, delay) => { pendingTimer = { callback, delay }; timers.push(pendingTimer); return pendingTimer; },
    clearTimeout: () => {},
  };
  vm.runInNewContext(source, context, { filename: sourceFile });

  return {
    container,
    context,
    hooks,
    state,
    saves,
    savedSecrets,
    upserts,
    removals,
    templateChanges,
    urgentCounts,
    links,
    timers,
    document,
    get secretLoads() { return secretLoads; },
    get pendingTimer() { return pendingTimer; },
    page: context.StartupTrackerCompanyPage.create(container, hooks),
  };
}

async function settleRender() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("the browser page limits pre-incorporation tabs and expands them after saving incorporation", async () => {
  const app = makePage();
  await app.page.render();
  assert.deepEqual(app.container.querySelectorAll("[data-company-tab]").map((button) => button.dataset.companyTab), ["profile", "setup"]);
  assert.match(app.container.innerHTML, /company\.notIncorporatedNote/);

  const incorporated = app.container.querySelector('[data-company-profile="incorporated"]');
  incorporated.checked = true;
  await incorporated.trigger("change");
  await settleRender();

  assert.equal(app.saves[0].profile.incorporated, true);
  assert.deepEqual(app.container.querySelectorAll("[data-company-tab]").map((button) => button.dataset.companyTab), ["profile", "setup", "obligations", "expenses", "document"]);
  assert.doesNotMatch(app.container.innerHTML, /company\.notIncorporatedNote/);
});

test("sensitive profile values stay masked until shown and save through the secrets hook", async () => {
  const app = makePage();
  await app.page.render();
  assert.equal(app.secretLoads, 1);
  assert.match(app.container.innerHTML, /type="password"[^>]*value="•••• 5678"[^>]*readonly/);
  assert.doesNotMatch(app.container.innerHTML, new RegExp(SECRET));
  assert.doesNotMatch(app.page.documentMarkdown(), new RegExp(SECRET));
  assert.equal(app.page.currentTemplate().id, "example-ltd");

  await app.container.querySelector('[data-company-show="field:taxId"]').trigger("click");
  let secret = app.container.querySelector('[data-company-secret="field:taxId"]');
  assert.equal(secret.type, "text");
  assert.equal(secret.readOnly, false);
  assert.equal(secret.focused, true, "revealing a secret moves focus to its field");
  secret.value = "  RO-TEST-87654321  ";
  await secret.trigger("change");
  assert.equal(app.state.companyProfile.fields.taxId, undefined, "sensitive fields do not enter the profile");
  assert.equal(app.pendingTimer.delay, 400);
  await app.pendingTimer.callback();
  assert.equal(app.savedSecrets[0].fields.taxId, "RO-TEST-87654321");
  app.page.forgetSecrets();
  await app.page.render();
  assert.equal(app.secretLoads, 2);
  assert.match(app.container.innerHTML, /type="password"[^>]*value="•••• 5678"/);
});

test("copying the company document reports clipboard errors in the live message", async () => {
  const app = makePage({ incorporated: true, copyText: async () => { throw new Error("clipboard unavailable"); } });
  await app.page.render();
  await app.container.querySelector('[data-company-tab="document"]').trigger("click");
  await settleRender();
  assert.match(app.container.innerHTML, /<p>Company Example Ltd <\/p>/);
  assert.doesNotMatch(app.container.innerHTML, new RegExp(SECRET));

  await app.container.querySelector("[data-company-copy]").trigger("click");
  assert.match(app.container.innerHTML, /company\.document\.copyFailed.*clipboard unavailable/);
});

test("adding a setup step validates the title and saves its date and status", async () => {
  const app = makePage({ incorporated: true });
  await app.page.render();
  await app.container.querySelector('[data-company-tab="setup"]').trigger("click");
  await settleRender();
  await app.container.querySelector('[data-company-add="step"]').trigger("click");

  const overlay = app.document.body.children.at(-1);
  const title = overlay.querySelector('[name="title"]');
  await overlay.trigger("click", overlay.querySelector("[data-cw-save]"));
  assert.match(overlay.querySelector(".record-window-state").textContent, /company\.required/);
  title.value = "Register the company";
  overlay.querySelector('[name="dueDate"]').value = "2026-10-29";
  overlay.querySelector('[name="status"]').value = "preparing";
  overlay.querySelector('[name="notes"]').value = "Collect the documents";
  const submit = await overlay.trigger("submit", overlay.querySelector("[data-cw-form]"));

  assert.equal(submit.defaultPrevented, true);
  assert.equal(app.upserts[0].section, "companySteps");
  assert.equal(app.upserts[0].record.title, "Register the company");
  assert.equal(app.upserts[0].record.dueDate, "2026-10-29");
  assert.equal(app.upserts[0].record.status, "preparing");
  assert.equal(app.upserts[0].record.notes, "Collect the documents");
  assert.equal(overlay.hidden, true);
});

test("the setup list opens urgent steps and lets you remove your own step", async () => {
  const template = richTemplate();
  const app = makePage({
    incorporated: true,
    template,
    sections: {
      companySteps: [
        { id: "registered", templateStepId: "register", status: "preparing", dueDate: "2026-10-25", notes: "Ready to file" },
        { id: "custom-step", title: "Ask the accountant", status: "", dueDate: "2026-10-10", notes: "Call first" },
      ],
    },
  });
  await app.page.render();
  await app.container.querySelector('[data-company-tab="setup"]').trigger("click");
  await settleRender();
  assert.match(app.container.innerHTML, /company\.setup\.after/);
  assert.match(app.container.innerHTML, /company\.verifiedOn/);
  assert.match(app.container.innerHTML, /company\.checkLocally/);
  assert.match(app.container.innerHTML, /company\.cost/);
  assert.deepEqual(app.urgentCounts.slice(-1), [2]);
  assert.equal(app.context.StartupTrackerCompanyPage.urgentItems({ steps: [{ id: "done", title: "Done", dueDate: "2026-10-19", status: "completed" }] }, { today: "2026-10-20" }).length, 1);
  assert.match(app.context.StartupTrackerCompanyPage.windowFieldHtml({ key: "status", label: "Status", type: "status" }), /<select id="cw-status"/);

  await app.container.querySelector("[data-company-urgent]").trigger("click");
  assert.doesNotMatch(app.container.innerHTML, /company-urgent-list" hidden/);
  await app.container.querySelector('[data-company-open="step:custom-step"]').trigger("click");
  const overlay = app.document.body.children.at(-1);
  assert.equal(overlay.querySelector("#companyWindowTitle").textContent, "Ask the accountant");
  assert.equal(overlay.querySelector("[data-cw-delete]").hidden, false);
  assert.equal(app.links.at(-1).kind, "comp");
  app.links.at(-1).onChange();
  await overlay.trigger("click", overlay.querySelector("[data-cw-delete]"));
  await settleRender();
  assert.deepEqual(app.removals.map(({ section, id }) => [section, id]), [["companySteps", "custom-step"]]);
  assert.equal(overlay.hidden, true);
});

test("obligations can be switched off and an event deadline can be added and filed", async () => {
  const app = makePage({ incorporated: true, template: richTemplate() });
  await app.page.render();
  await app.container.querySelector('[data-company-tab="obligations"]').trigger("click");
  await settleRender();
  assert.match(app.container.innerHTML, /company\.due\.fixed/);
  assert.match(app.container.innerHTML, /company\.checkLocally/);
  assert.ok(app.container.querySelector('[data-company-add="deadline:event-report"]'));

  await app.container.querySelector('[data-company-open="obligation:annual-report"]').trigger("click");
  const overlay = app.document.body.children.at(-1);
  overlay.querySelector('[name="disabled"]').checked = true;
  overlay.querySelector('[name="notes"]').value = "Accountant will file it";
  await overlay.trigger("click", overlay.querySelector("[data-cw-save]"));
  assert.equal(app.upserts[0].section, "companyObligations");
  assert.equal(app.upserts[0].record.templateObligationId, "annual-report");
  assert.equal(app.upserts[0].record.disabled, true);
  assert.equal(app.upserts[0].record.title, "Annual report");

  const addDate = app.container.querySelector('[data-company-add="deadline:event-report"]');
  await addDate.trigger("click");
  const dateOverlay = app.document.body.children.at(-1);
  dateOverlay.querySelector('[name="dueDate"]').value = "2026-10-30";
  dateOverlay.querySelector('[name="status"]').value = "preparing";
  await dateOverlay.trigger("click", dateOverlay.querySelector("[data-cw-save]"));
  const added = app.upserts[1].record;
  assert.equal(app.upserts[1].section, "companyDeadlines");
  assert.equal(added.id, "event-report@2026-10-30");
  assert.equal(added.manual, true);
  assert.equal(added.status, "preparing");

  const urgent = app.container.querySelector("[data-company-urgent]");
  assert.ok(urgent);
  await urgent.trigger("click");
  await app.container.querySelector('[data-company-open="deadline:event-report@2026-10-30"]').trigger("click");
  const filingOverlay = app.document.body.children.at(-1);
  filingOverlay.querySelector('[name="status"]').value = "completed";
  filingOverlay.querySelector('[name="notes"]').value = "Filed online";
  await filingOverlay.trigger("click", filingOverlay.querySelector("[data-cw-save]"));
  assert.equal(app.upserts[2].record.status, "completed");
  assert.equal(app.upserts[2].record.notes, "Filed online");
  assert.equal(app.urgentCounts.at(-1), 0);
});

test("a new obligation keeps the due rule chosen in its edit window", async () => {
  const app = makePage({ incorporated: true });
  await app.page.render();
  await app.container.querySelector('[data-company-tab="obligations"]').trigger("click");
  await settleRender();
  await app.container.querySelector('[data-company-add="obligation"]').trigger("click");
  const overlay = app.document.body.children.at(-1);
  overlay.querySelector('[name="title"]').value = "Quarterly insurance check";
  overlay.querySelector('[name="frequency"]').value = "quarterly";
  overlay.querySelector('[name="dueDay"]').value = "15";
  overlay.querySelector('[name="notes"]').value = "Ask the broker";
  await overlay.trigger("click", overlay.querySelector("[data-cw-save]"));
  const created = app.upserts[0].record;
  assert.equal(app.upserts[0].section, "companyObligations");
  assert.equal(created.title, "Quarterly insurance check");
  assert.deepEqual(JSON.parse(JSON.stringify(created.due)), { rule: "relative-to-period-end", months: 1, day: 15 });
  assert.equal(created.notes, "Ask the broker");

  await app.container.querySelector(`[data-company-open="obligation:${created.id}"]`).trigger("click");
  const edit = app.document.body.children.at(-1);
  edit.querySelector('[name="frequency"]').value = "monthly";
  edit.querySelector('[name="dueDay"]').value = "last";
  await edit.trigger("click", edit.querySelector("[data-cw-save]"));
  assert.deepEqual(JSON.parse(JSON.stringify(app.upserts[1].record.due)), { rule: "fixed-date", day: "last" });
});

test("expenses validate, update the monthly budget, link files and respect delete confirmation", async () => {
  let allowDelete = false;
  const template = richTemplate();
  const app = makePage({
    incorporated: true,
    template,
    profile: { templateId: template.id, incorporated: true, monthlyBudget: 200, fields: { legalName: "Example Ltd" } },
    sections: { companyExpenses: [] },
    confirm: async () => allowDelete,
  });
  await app.page.render();
  await app.container.querySelector('[data-company-tab="expenses"]').trigger("click");
  await settleRender();
  assert.match(app.container.innerHTML, /company\.expenses\.none/);
  await app.container.querySelector('[data-company-add="expense"]').trigger("click");
  const overlay = app.document.body.children.at(-1);
  assert.equal(overlay.hidden, false);
  assert.equal(overlay.querySelector('[name="date"]').value, "2026-10-20");
  await overlay.trigger("click", overlay.querySelector("[data-cw-save]"));
  assert.match(overlay.querySelector(".record-window-state").textContent, /company\.required/);
  overlay.querySelector('[name="title"]').value = "Bookkeeping";
  overlay.querySelector('[name="amount"]').value = "250";
  overlay.querySelector('[name="currency"]').value = "ron";
  overlay.querySelector('[name="category"]').value = "admin";
  overlay.querySelector('[name="recurring"]').value = "monthly";
  overlay.querySelector('[name="paid"]').checked = true;
  await overlay.trigger("click", overlay.querySelector("[data-cw-save]"));

  const created = app.upserts[0].record;
  assert.equal(app.upserts[0].section, "companyExpenses");
  assert.equal(created.amount, 250);
  assert.equal(created.currency, "RON");
  assert.equal(created.category, "admin");
  assert.equal(created.recurring, "monthly");
  assert.equal(created.paid, true);
  assert.match(app.container.innerHTML, /company-budget is-over/);
  assert.match(app.container.innerHTML, /company\.expenses\.over/);
  assert.ok(app.container.innerHTML.includes(CompanyPage.money(250, "RON", "en")), "the saved expense row formats the amount in its currency");

  await app.page.show("expense", created.id);
  assert.equal(app.links.at(-1).kind, "expense");
  assert.equal(app.links.at(-1).id, created.id);
  const edit = app.document.body.children.at(-1);
  edit.querySelector('[name="amount"]').value = "120";
  edit.querySelector('[name="paid"]').checked = false;
  await edit.trigger("click", edit.querySelector("[data-cw-save]"));
  assert.equal(app.upserts[1].record.amount, 120);
  assert.equal(app.upserts[1].record.paid, false);
  assert.doesNotMatch(app.container.innerHTML, /company-budget is-over/);

  await app.page.show("expense", created.id);
  const remove = app.document.body.children.at(-1);
  await remove.trigger("click", remove.querySelector("[data-cw-delete]"));
  await settleRender();
  assert.equal(app.removals.length, 0, "cancelled confirmation leaves the expense alone");
  allowDelete = true;
  await remove.trigger("click", remove.querySelector("[data-cw-delete]"));
  await settleRender();
  assert.deepEqual(app.removals.map(({ section, id }) => [section, id]), [["companyExpenses", created.id]]);
  assert.match(app.container.innerHTML, /company\.expenses\.none/);
});

test("profile edits update localization, company records, people and private bank details", async () => {
  let allowDelete = false;
  const template = richTemplate();
  const app = makePage({
    incorporated: true,
    template,
    profile: {
      templateId: template.id,
      incorporated: true,
      subdivision: "EX-N",
      conditions: ["vat"],
      fields: { legalName: "Example Ltd", businessPurpose: "Build software", industry: "software", shareCapital: 40 },
      people: [{ id: "p1", name: "Ada", role: "director", ownershipPercent: 70, appointedOn: "2026-01-01" }],
    },
    secrets: {
      fields: { taxId: SECRET },
      people: { p1: { idNumber: "ID-TEST-123456" } },
      bankAccounts: [{ id: "b1", label: "Operating", currency: "RON", account: "BANK-TEST-765432" }],
    },
    confirm: async () => allowDelete,
  });
  await app.page.render();
  assert.match(app.container.innerHTML, /Region/);
  assert.match(app.container.innerHTML, /company\.people\.total/);
  assert.match(app.container.innerHTML, /value="•••• 3456"/);
  assert.match(app.container.innerHTML, /value="•••• 5432"/);
  assert.match(app.page.documentMarkdown(), /Ada, Director, 70%/);

  await app.container.querySelector('[data-company-language="ro"]').trigger("click");
  assert.equal(app.state.companyProfile.documentLanguage, "ro");
  assert.match(app.container.innerHTML, /Nume legal/);
  const condition = app.container.querySelector('[data-company-condition="vat"]');
  condition.checked = false;
  await condition.trigger("change");
  assert.deepEqual(Array.from(app.state.companyProfile.conditions), []);
  const subdivision = app.container.querySelector('[data-company-profile="subdivision"]');
  subdivision.value = "EX-N";
  await subdivision.trigger("change");
  await settleRender();
  assert.equal(app.state.companyProfile.subdivision, "EX-N");

  const invalidYearEnd = app.container.querySelector('[data-company-profile="fiscalYearEnd"]');
  invalidYearEnd.value = "13-40";
  const savesBeforeInvalid = app.saves.length;
  await invalidYearEnd.trigger("change");
  assert.equal(app.saves.length, savesBeforeInvalid);
  assert.match(app.container.innerHTML, /company\.profile\.fiscalYearEndInvalid/);
  const validYearEnd = app.container.querySelector('[data-company-profile="fiscalYearEnd"]');
  validYearEnd.value = "03-31";
  await validYearEnd.trigger("change");
  await settleRender();
  assert.equal(app.state.companyProfile.fiscalYearEnd, "03-31");
  const budget = app.container.querySelector('[data-company-profile="monthlyBudget"]');
  budget.value = "500";
  await budget.trigger("change");
  await settleRender();
  assert.equal(app.state.companyProfile.monthlyBudget, 500);

  const purpose = app.container.querySelector('[data-company-field="businessPurpose"]');
  purpose.value = "  Build reliable software  ";
  await purpose.trigger("change");
  assert.equal(app.state.companyProfile.fields.businessPurpose, "Build reliable software");
  const industry = app.container.querySelector('[data-company-field="industry"]');
  industry.value = "software";
  await industry.trigger("change");
  assert.equal(app.state.companyProfile.fields.industry, "software");

  await app.container.querySelector('[data-company-show="person:p1"]').trigger("click");
  const personId = app.container.querySelector('[data-company-secret="person:p1"]');
  personId.value = "ID-NEW-998877";
  await personId.trigger("change");
  await app.pendingTimer.callback();
  assert.equal(app.savedSecrets.at(-1).people.p1.idNumber, "ID-NEW-998877");

  const ownership = app.container.querySelector('[data-person-field="ownershipPercent"]');
  ownership.value = "45.5";
  await ownership.trigger("change");
  assert.equal(app.state.companyProfile.people[0].ownershipPercent, 45.5);
  await app.container.querySelector("[data-person-add]").trigger("click");
  assert.equal(app.state.companyProfile.people.length, 2);
  assert.equal(app.state.companyProfile.people[1].role, "director");
  const newPersonId = app.state.companyProfile.people[1].id;
  await app.container.querySelector('[data-person-remove="p1"]').trigger("click");
  await settleRender();
  assert.equal(app.state.companyProfile.people.length, 2, "cancelled confirmation keeps the person");
  allowDelete = true;
  await app.container.querySelector('[data-person-remove="p1"]').trigger("click");
  assert.deepEqual(Array.from(app.state.companyProfile.people, (person) => person.id), [newPersonId]);
  await app.pendingTimer.callback();
  assert.equal(app.savedSecrets.at(-1).people.p1, undefined);

  const bankCurrency = app.container.querySelector('[data-bank-field="currency"]');
  bankCurrency.value = "usd-extra";
  await bankCurrency.trigger("change");
  assert.equal(app.pendingTimer.delay, 400);
  await app.pendingTimer.callback();
  assert.equal(app.savedSecrets.at(-1).bankAccounts[0].currency, "USD");
  await app.container.querySelector('[data-company-show="bank:b1"]').trigger("click");
  const bankSecret = app.container.querySelector('[data-company-secret="bank:b1"]');
  bankSecret.value = "BANK-NEW-123456";
  await bankSecret.trigger("change");
  await app.pendingTimer.callback();
  assert.equal(app.savedSecrets.at(-1).bankAccounts[0].account, "BANK-NEW-123456");
  await app.container.querySelector('[data-bank-remove="b1"]').trigger("click");
  assert.equal(app.container.querySelectorAll('[data-bank-field="currency"]').length, 0);
  await app.pendingTimer.callback();
});

test("load errors, missing templates and legacy company documents remain usable", async () => {
  let copied = "";
  const missingTemplate = makePage({
    profile: {
      templateId: "",
      incorporated: true,
      legalForm: "LLC",
      countryName: "Exampleland",
      incorporationDate: "2025-02-03",
      people: [{ id: "founder", name: "Sam", role: "Founder", ownershipPercent: 100 }],
    },
    listTemplates: async () => { throw new Error("catalog offline"); },
    loadSecrets: async () => { throw new Error("secrets offline"); },
    copyText: async (markdown) => { copied = markdown; },
  });
  await missingTemplate.page.render();
  assert.match(missingTemplate.container.innerHTML, /company\.templatesFailed/);
  assert.equal(missingTemplate.templateChanges.length, 0, "an initially empty template id needs no calendar reset");
  assert.match(missingTemplate.page.documentMarkdown(), /company\.profile\.legalForm: LLC/);
  assert.match(missingTemplate.page.documentMarkdown(), /company\.profile\.countryName: Exampleland/);
  assert.match(missingTemplate.page.documentMarkdown(), /Sam, Founder, 100%/);
  await missingTemplate.page.show("expense", "");
  assert.equal(missingTemplate.document.body.children.length, 0);
  await missingTemplate.container.querySelector('[data-company-tab="setup"]').trigger("click");
  await settleRender();
  assert.match(missingTemplate.container.innerHTML, /company\.pickFirst/);
  await missingTemplate.container.querySelector('[data-company-tab="obligations"]').trigger("click");
  await settleRender();
  assert.match(missingTemplate.container.innerHTML, /company\.pickFirst/);
  await missingTemplate.container.querySelector('[data-company-tab="document"]').trigger("click");
  await settleRender();
  assert.match(missingTemplate.container.innerHTML, /# company\.title/);
  await missingTemplate.container.querySelector("[data-company-copy]").trigger("click");
  assert.match(copied, /Sam, Founder, 100%/);
  assert.match(missingTemplate.container.innerHTML, /company\.document\.copied/);

  const failedTemplate = makePage({
    profile: { templateId: "broken-template", incorporated: true },
    listTemplates: async () => ({ templates: [], ranking: null }),
    loadTemplate: async () => { throw new Error("template offline"); },
  });
  await failedTemplate.page.render();
  assert.match(failedTemplate.container.innerHTML, /company\.templateFailed/);
  assert.equal(failedTemplate.templateChanges.at(-1), null);
  const clearTemplate = failedTemplate.container.querySelector('[data-company-profile="templateId"]');
  clearTemplate.value = "";
  await clearTemplate.trigger("change");
  await settleRender();
  assert.equal(failedTemplate.templateChanges.at(-1), null, "clearing a previously selected template resets the calendar");

  const generic = { ...defaultTemplate(), id: "generic" };
  const failedSecrets = makePage({
    template: generic,
    profile: { templateId: "generic", incorporated: true },
    loadSecrets: async () => { throw new Error("secret route offline"); },
  });
  await failedSecrets.page.render();
  assert.match(failedSecrets.container.innerHTML, /company\.secretsFailed/);

  const saveFailure = makePage({
    saveSecrets: async () => { throw new Error("disk full"); },
  });
  await saveFailure.page.render();
  await saveFailure.container.querySelector('[data-company-show="field:taxId"]').trigger("click");
  const secret = saveFailure.container.querySelector('[data-company-secret="field:taxId"]');
  secret.value = "new value";
  await secret.trigger("change");
  await saveFailure.pendingTimer.callback();
  assert.match(saveFailure.container.innerHTML, /company\.secretsSaveFailed.*disk full/);
});
