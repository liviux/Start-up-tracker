"use strict";

// Exercise the Categories editor's DOM events and API requests in isolated VMs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const I18n = require("../public/js/i18n.js");

const taxonomyFile = path.resolve(__dirname, "../public/js/taxonomy-model.js");
const editorFile = path.resolve(__dirname, "../public/js/categories-editor.js");
const taxonomySource = fs.readFileSync(taxonomyFile, "utf8");
const editorSource = fs.readFileSync(editorFile, "utf8");
I18n.setStrings(JSON.parse(fs.readFileSync(path.resolve(__dirname, "../content/i18n/en.json"), "utf8")));

class Element {
  constructor(document, tagName) {
    this.ownerDocument = document;
    this.tagName = tagName.toLowerCase();
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = new Map();
    this._text = "";
    this._value = undefined;
    this._className = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const add = force === undefined ? !classes.has(name) : force;
        if (add) classes.add(name);
        else classes.delete(name);
        return add;
      },
    };
  }

  set className(value) {
    this._className = String(value || "");
    this.classList.remove(...[...this.className.split(/\s+/)].filter(Boolean));
    this.classList.add(...this.className.split(/\s+/).filter(Boolean));
  }
  get className() { return this._className; }
  set textContent(value) { this.children = []; this._text = String(value ?? ""); }
  get textContent() { return this._text + this.children.map((child) => child instanceof Element ? child.textContent : String(child)).join(""); }
  set value(value) { this._value = String(value ?? ""); }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tagName === "select") return this.options.find((option) => option.selected)?.value || this.options[0]?.value || "";
    return this.getAttribute("value") ?? (this.tagName === "textarea" ? this.textContent : "");
  }
  get options() { return this.children.filter((child) => child instanceof Element && child.tagName === "option"); }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      this.children.push(child instanceof Element ? child : String(child));
    }
  }
  replaceChildren(...children) { this.children = []; this._text = ""; this.append(...children); }
  focus() { this.ownerDocument.activeElement = this; }
  async fire(type, extra = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...extra,
    };
    for (const listener of this.listeners.get(type) || []) await listener(event);
    return event;
  }
  click() { return this.fire("click"); }
}

class Document {
  constructor() { this.activeElement = null; }
  createElement(tagName) { return new Element(this, tagName); }
}

function descendants(root) {
  const out = [];
  const visit = (node) => {
    if (!(node instanceof Element)) return;
    out.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return out;
}

const find = (root, predicate) => descendants(root).find(predicate) || null;
const findAll = (root, predicate) => descendants(root).filter(predicate);
const button = (root, text) => find(root, (node) => node.tagName === "button" && node.textContent.trim() === text);
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() { await tick(); await tick(); }

const fixtureNodes = () => [
  { id: "mk.content", section: "mk", level: "category", parentId: null, name: "Content", shortName: "Posts", description: "Stories and posts", order: 1, custom: false },
  { id: "mk.content.blog", section: "mk", level: "subcategory", parentId: "mk.content", name: "Blog", description: "Long form writing", order: 1, custom: false },
  { id: "mk.content.blog.guide", section: "mk", level: "type", parentId: "mk.content.blog", name: "Guide", description: "Helpful guides", order: 1, custom: false },
  { id: "mk.events", section: "mk", level: "category", parentId: null, name: "Events", shortName: "Events", description: "Meet people", order: 2, custom: false },
  { id: "mk.events.webinar", section: "mk", level: "subcategory", parentId: "mk.events", name: "Webinars", description: "Online events", order: 1, custom: false },
  { id: "po.grants", section: "po", level: "category", parentId: null, name: "Grants", shortName: "Grants", description: "Grant programs", order: 1, custom: false },
  { id: "fu.seed", section: "fu", level: "category", parentId: null, name: "Seed", shortName: "Seed", description: "Seed funding", order: 1, custom: false },
];

function createEditor({ nodes = fixtureNodes(), usage = { "mk.content": 2, "mk.content.blog": 1 }, updates = [], targets = {} } = {}) {
  const api = { nodes: JSON.parse(JSON.stringify(nodes)), usage: { ...usage }, updates: JSON.parse(JSON.stringify(updates)) };
  const requests = [];
  const failures = new Map();
  let nextId = 1;
  let enabled = { enabled: api.nodes.filter((node) => node.id !== "mk.content.blog.guide").map((node) => node.id) };
  const json = (value) => JSON.parse(JSON.stringify(value));
  const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => json(body) });

  const fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : {};
    requests.push({ url, method, body });
    if (failures.has(url)) {
      const message = failures.get(url);
      failures.delete(url);
      return response({ message }, 400);
    }
    if (url === "/api/taxonomy" && method === "GET") return response({ nodes: api.nodes, usage: api.usage, updates: api.updates });
    if (url === "/api/taxonomy/nodes" && method === "POST") {
      const parent = body.parentId ? api.nodes.find((node) => node.id === body.parentId) : null;
      const section = parent?.section || body.section;
      const level = parent ? (parent.level === "category" ? "subcategory" : "type") : "category";
      const base = `${parent?.id || section}.${body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
      const id = `${base}-${nextId++}`;
      const siblings = api.nodes.filter((node) => node.section === section && node.parentId === (parent?.id || null));
      const node = { id, section, level, parentId: parent?.id || null, name: body.name, shortName: body.shortName, description: body.description, order: siblings.length + 1, custom: true };
      api.nodes.push(node);
      return response({ node });
    }
    const nodeMatch = url.match(/^\/api\/taxonomy\/nodes\/([^/]+)(?:\/(reset|merge|delete))?$/);
    if (nodeMatch) {
      const id = decodeURIComponent(nodeMatch[1]);
      const action = nodeMatch[2] || "edit";
      const node = api.nodes.find((entry) => entry.id === id);
      if (action === "edit" && method === "PATCH") {
        Object.assign(node, body);
        return response({ node });
      }
      if (action === "reset" && method === "POST") {
        node.name = node.defaultName || "Content";
        node.description = node.defaultDescription || "Stories and posts";
        return response({ node });
      }
      if (action === "merge" && method === "POST") {
        const moved = api.usage[id] || 0;
        api.nodes = api.nodes.filter((entry) => entry.id !== id).map((entry) => entry.parentId === id ? { ...entry, parentId: body.into } : entry);
        return response({ moved });
      }
      if (action === "delete" && method === "POST") {
        const removed = new Set([id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const entry of api.nodes) if (removed.has(entry.parentId) && !removed.has(entry.id)) { removed.add(entry.id); grew = true; }
        }
        const moved = api.usage[id] || 0;
        api.nodes = api.nodes.filter((entry) => !removed.has(entry.id));
        return response({ moved });
      }
    }
    if (url === "/api/taxonomy/reorder" && method === "POST") {
      body.ids.forEach((id, index) => { const node = api.nodes.find((entry) => entry.id === id); node.order = index + 1; });
      return response({ ids: body.ids });
    }
    if (url === "/api/taxonomy/library/accept" && method === "POST") {
      const accepted = new Set(body.ids);
      const added = api.updates.filter((node) => accepted.has(node.id));
      api.nodes.push(...added);
      api.updates = api.updates.filter((node) => !accepted.has(node.id));
      return response({ added });
    }
    if (url === "/api/taxonomy/import" && method === "POST") {
      const incoming = body.library.nodes || [];
      const known = new Set(api.nodes.map((node) => node.id));
      const added = incoming.filter((node) => !known.has(node.id)).map((node) => ({ ...node, custom: true }));
      api.nodes.push(...added);
      return response({ added, skipped: incoming.length - added.length });
    }
    return response({ message: `Unexpected ${method} ${url}` }, 404);
  };

  const taxonomyContext = { self: {}, fetch };
  vm.runInNewContext(taxonomySource, taxonomyContext, { filename: taxonomyFile });
  const Taxonomy = taxonomyContext.self.StartupTrackerTaxonomy;
  Taxonomy.setEnabled(enabled);
  const document = new Document();
  const root = document.createElement("div");
  const taxonomyChanges = [];
  const enabledChanges = [];
  const openedTargets = [];
  const page = {
    async taxonomyChanged(options = {}) { taxonomyChanges.push(options); },
    async setEnabledTaxonomy(selection) { enabled = json(selection); enabledChanges.push(enabled); Taxonomy.setEnabled(selection); },
    targetsForNode: (section, id) => targets[id] || [],
    openTarget: (section, id) => openedTargets.push({ section, id }),
  };
  const window = {
    StartupTrackerTaxonomy: Taxonomy,
    StartupTrackerI18n: I18n,
    StartupTrackerSections: { byId: (id) => ({ short: id.toUpperCase() }) },
    StartupTrackerPage: page,
  };
  const context = { window, document, Node: Element, fetch, console };
  context.globalThis = context;
  vm.runInNewContext(editorSource, context, { filename: editorFile });

  return {
    api,
    requests,
    failures,
    root,
    page,
    Taxonomy,
    editor: window.StartupTrackerCategoriesEditor,
    taxonomyChanges,
    enabledChanges,
    openedTargets,
    get enabled() { return enabled; },
    async render() { await window.StartupTrackerCategoriesEditor.render(root); },
    fail(url, message = "write failed") { failures.set(url, message); },
  };
}

function nodeRow(root, id) { return find(root, (node) => node.tagName === "li" && node.dataset.nodeId === id); }
function fieldControl(form, tagName) { return findAll(form, (node) => node.tagName === tagName); }
function editButton(row) { return button(row, I18n.t("categories.edit")); }
function deleteButton(row) { return button(row, I18n.t("categories.delete")); }

test("the tree searches ancestors, switches sections, toggles nodes and opens their targets", async () => {
  const browser = createEditor({ targets: { "mk.content": [{ id: "target-1", name: "Launch post", statusLabel: "Planned" }] } });
  await browser.render();
  assert.ok(nodeRow(browser.root, "mk.content"));
  assert.equal(nodeRow(browser.root, "mk.content.blog"), null, "child branches start folded");

  const content = nodeRow(browser.root, "mk.content");
  const contentCheckbox = find(content, (node) => node.tagName === "input" && node.getAttribute("type") === "checkbox");
  assert.equal(contentCheckbox.checked, true);
  await contentCheckbox.fire("change", { target: { checked: false } });
  assert.equal(browser.Taxonomy.isEnabled("mk.content.blog"), false);
  assert.deepEqual(browser.enabledChanges.at(-1).enabled.includes("mk.content"), false);
  await button(nodeRow(browser.root, "mk.content"), "▸").click();
  const blog = nodeRow(browser.root, "mk.content.blog");
  assert.equal(find(blog, (node) => node.tagName === "input" && node.getAttribute("type") === "checkbox").disabled, true, "a child cannot be enabled under an off parent");
  const refreshedContent = nodeRow(browser.root, "mk.content");
  const contentOn = find(refreshedContent, (node) => node.tagName === "input" && node.getAttribute("type") === "checkbox");
  contentOn.checked = true;
  await contentOn.fire("change");
  assert.equal(browser.Taxonomy.isEnabled("mk.content.blog.guide"), true, "turning a branch on enables its descendants");

  const search = find(browser.root, (node) => node.classList.contains("categories-search"));
  search.value = "blog guide";
  await search.fire("input");
  assert.ok(nodeRow(browser.root, "mk.content"));
  assert.ok(nodeRow(browser.root, "mk.content.blog"));
  assert.ok(nodeRow(browser.root, "mk.content.blog.guide"));
  assert.equal(search.ownerDocument.activeElement.classList.contains("categories-search"), true);

  search.value = "no category matches this";
  await search.fire("input");
  assert.match(browser.root.textContent, /No category matches/);
  search.value = "";
  await search.fire("input");
  const selectedTab = find(browser.root, (node) => node.tagName === "button" && node.dataset.section === "po");
  await selectedTab.click();
  assert.ok(nodeRow(browser.root, "po.grants"));
  assert.equal(nodeRow(browser.root, "mk.content"), null);

  const mkTab = find(browser.root, (node) => node.tagName === "button" && node.dataset.section === "mk");
  await mkTab.click();
  const targetsToggle = find(nodeRow(browser.root, "mk.content"), (node) => node.tagName === "button" && node.classList.contains("categories-usage"));
  await targetsToggle.click();
  assert.match(browser.root.textContent, /Launch post/);
  assert.match(browser.root.textContent, /other startups/);
  const targetButton = find(browser.root, (node) => node.tagName === "button" && node.classList.contains("categories-target"));
  await targetButton.click();
  assert.deepEqual(browser.openedTargets, [{ section: "mk", id: "target-1" }]);
});

test("category forms validate, normalize, create, edit and reset through the library API", async () => {
  const browser = createEditor();
  await browser.render();
  await button(browser.root, I18n.t("categories.addCategory")).click();
  let form = find(browser.root, (node) => node.tagName === "form");
  let inputs = fieldControl(form, "input");
  let description = fieldControl(form, "textarea")[0];
  assert.equal(inputs.length, 2, "a category has a name and short name");
  description.value = "";
  await form.fire("submit");
  assert.match(browser.root.textContent, /needs a name and a description/i);

  form = find(browser.root, (node) => node.tagName === "form");
  inputs = fieldControl(form, "input");
  description = fieldControl(form, "textarea")[0];
  inputs[0].value = "  Spring   grants ";
  inputs[1].value = "  ";
  description.value = "  Funding   for early founders. ";
  await description.fire("input");
  assert.match(form.textContent, /characters left/i);
  await form.fire("submit");
  await settle();

  const createRequest = browser.requests.find((request) => request.method === "POST" && request.url === "/api/taxonomy/nodes");
  assert.deepEqual(createRequest.body, { name: "Spring grants", description: "Funding for early founders.", shortName: "Spring grants", section: "mk", parentId: null, origin: "ui" });
  const created = browser.api.nodes.find((node) => node.id.includes("spring-grants"));
  assert.ok(created);
  assert.ok(browser.enabled.enabled.includes(created.id), "a new node is enabled for this startup");
  assert.match(find(browser.root, (node) => node.classList.contains("categories-status")).textContent, /Spring grants/);
  assert.ok(nodeRow(browser.root, created.id));

  const parent = nodeRow(browser.root, "mk.content");
  await button(parent, I18n.t("categories.addSubcategory")).click();
  form = find(browser.root, (node) => node.tagName === "form");
  inputs = fieldControl(form, "input");
  description = fieldControl(form, "textarea")[0];
  inputs[0].value = "Newsletters";
  description.value = "Email updates";
  await form.fire("submit");
  await settle();
  const childCreate = browser.requests.filter((request) => request.method === "POST" && request.url === "/api/taxonomy/nodes")[1];
  assert.equal(childCreate.body.parentId, "mk.content");
  assert.equal(browser.api.nodes.find((node) => node.name === "Newsletters").level, "subcategory");

  const content = nodeRow(browser.root, "mk.content");
  await editButton(content).click();
  form = find(browser.root, (node) => node.tagName === "form");
  inputs = fieldControl(form, "input");
  description = fieldControl(form, "textarea")[0];
  inputs[0].value = "  Content and stories ";
  inputs[1].value = "Writing";
  description.value = "  Articles, guides and news. ";
  await form.fire("submit");
  await settle();
  const patch = browser.requests.find((request) => request.method === "PATCH");
  assert.equal(patch.url, "/api/taxonomy/nodes/mk.content");
  assert.equal(patch.body.name, "Content and stories");
  assert.equal(patch.body.shortName, "Writing");
  assert.match(browser.root.textContent, /Content and stories/);

  await editButton(nodeRow(browser.root, "mk.content")).click();
  await button(find(browser.root, (node) => node.tagName === "form"), I18n.t("categories.reset")).click();
  await settle();
  assert.ok(browser.requests.some((request) => request.url === "/api/taxonomy/nodes/mk.content/reset" && request.body.origin === "ui"));
  assert.equal(browser.api.nodes.find((node) => node.id === "mk.content").name, "Content");

  browser.fail("/api/taxonomy/nodes/mk.content");
  await editButton(nodeRow(browser.root, "mk.content")).click();
  form = find(browser.root, (node) => node.tagName === "form");
  fieldControl(form, "input")[0].value = "Failed edit";
  fieldControl(form, "textarea")[0].value = "Description";
  await form.fire("submit");
  await settle();
  const status = find(browser.root, (node) => node.classList.contains("categories-status"));
  assert.equal(status.dataset.kind, "error");
  assert.match(status.textContent, /write failed/);
});

test("reorder, merge and delete preserve the move decisions for used categories", async () => {
  const ordered = createEditor();
  await ordered.render();
  const first = nodeRow(ordered.root, "mk.content");
  await button(first, "↓").click();
  await settle();
  assert.deepEqual(ordered.requests.find((request) => request.url === "/api/taxonomy/reorder").body.ids, ["mk.events", "mk.content"]);

  await button(nodeRow(ordered.root, "mk.content"), I18n.t("categories.mergeButton")).click();
  let mergeForm = find(ordered.root, (node) => node.classList.contains("categories-form"));
  const into = find(mergeForm, (node) => node.tagName === "select");
  assert.deepEqual(into.options.map((option) => option.value), ["mk.events"]);
  into.value = "mk.events";
  await button(mergeForm, I18n.t("categories.merge")).click();
  await settle();
  const merge = ordered.requests.find((request) => request.url.endsWith("/mk.content/merge"));
  assert.equal(merge.body.into, "mk.events");
  assert.equal(ordered.taxonomyChanges.at(-1).recordsMoved, true);
  assert.equal(ordered.api.nodes.some((node) => node.id === "mk.content"), false);
  assert.equal(ordered.api.nodes.find((node) => node.id === "mk.content.blog").parentId, "mk.events");

  const deleting = createEditor();
  await deleting.render();
  await deleteButton(nodeRow(deleting.root, "mk.content")).click();
  let deleteForm = find(deleting.root, (node) => node.classList.contains("categories-danger"));
  const moveTo = find(deleteForm, (node) => node.tagName === "select");
  assert.ok(moveTo, "used categories require a destination");
  moveTo.value = "mk.events";
  await button(deleteForm, I18n.t("categories.moveAndDelete")).click();
  await settle();
  const deletion = deleting.requests.find((request) => request.url.endsWith("/mk.content/delete"));
  assert.equal(deletion.body.moveTo, "mk.events");
  assert.equal(deleting.taxonomyChanges.at(-1).recordsMoved, true);
  assert.equal(deleting.api.nodes.some((node) => node.id === "mk.content.blog"), false);

  const unused = createEditor({ usage: {} });
  await unused.render();
  await deleteButton(nodeRow(unused.root, "mk.events")).click();
  deleteForm = find(unused.root, (node) => node.classList.contains("categories-danger"));
  assert.equal(find(deleteForm, (node) => node.tagName === "select"), null);
  await button(deleteForm, I18n.t("categories.delete")).click();
  await settle();
  assert.equal(unused.requests.find((request) => request.url.endsWith("/mk.events/delete")).body.moveTo, "");
});

test("accepting library updates and importing a file refreshes the shared tree", async () => {
  const incoming = { id: "mk.new-library", section: "mk", level: "category", parentId: null, name: "Research", shortName: "Research", description: "Research work", order: 3, custom: false };
  const update = { id: "mk.new-release", section: "mk", level: "category", parentId: null, name: "New release", shortName: "Release", description: "New library category", order: 4, custom: false };
  const browser = createEditor({ updates: [update] });
  await browser.render();
  const updateBox = find(find(browser.root, (node) => node.classList.contains("categories-updates")), (node) => node.tagName === "input");
  assert.equal(updateBox.checked, true);
  await button(find(browser.root, (node) => node.classList.contains("categories-updates")), I18n.t("categories.addSelected")).click();
  await settle();
  assert.ok(browser.api.nodes.some((node) => node.id === update.id));
  assert.equal(browser.api.updates.length, 0);
  assert.ok(browser.taxonomyChanges.length > 0);

  const exportLink = find(browser.root, (node) => node.tagName === "a" && node.classList.contains("secondary-button"));
  assert.equal(exportLink.getAttribute("href"), "/api/taxonomy/export");
  assert.equal(exportLink.getAttribute("download"), "startup-tracker-categories.json");
  const file = find(browser.root, (node) => node.tagName === "input" && node.getAttribute("type") === "file");
  file.files = [{ text: async () => JSON.stringify({ format: "startup-tracker-taxonomy", formatVersion: 1, nodes: [incoming, update] }) }];
  file.value = "picked.json";
  await file.fire("change");
  await settle();
  const imported = browser.requests.find((request) => request.url === "/api/taxonomy/import");
  assert.equal(imported.body.library.format, "startup-tracker-taxonomy");
  assert.equal(browser.api.nodes.some((node) => node.id === incoming.id), true);
  assert.equal(browser.api.nodes.find((node) => node.id === incoming.id).custom, true);
  assert.equal(file.value, "", "the file input can pick the same library again");
  assert.equal(browser.taxonomyChanges.at(-1).recordsMoved, false);
});
