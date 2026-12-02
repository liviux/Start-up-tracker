"use strict";

// Exercise the browser-only behavior in the agents UI without adding a DOM
// dependency. The element stub covers only the APIs these two views use.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

class Element {
  constructor(tagName, props = {}, children = []) {
    this.tagName = tagName.toLowerCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.dataset = {};
    this.listeners = new Map();
    this._text = "";
    this._html = "";
    if (["input", "select", "textarea"].includes(this.tagName)) this.value = "";
    for (const [key, value] of Object.entries(props)) {
      if (key === "text") this.textContent = value;
      else if (key === "dataset") Object.assign(this.dataset, value);
      else if (key === "on") for (const [event, listener] of Object.entries(value)) this.addEventListener(event, listener);
      else if (key.startsWith("data-")) {
        this.attributes[key] = String(value);
        this.dataset[key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
      } else if (key.startsWith("aria-") || key === "role") this.attributes[key] = String(value);
      else this[key] = value;
    }
    this.append(...children.flat(Infinity));
  }

  get textContent() {
    return this._text + this.children.map((child) => child instanceof Element ? child.textContent : String(child)).join("");
  }
  set textContent(value) {
    for (const child of this.children) if (child instanceof Element) child.parentElement = null;
    this.children = [];
    this._text = String(value ?? "");
  }
  get innerHTML() { return this._html; }
  set innerHTML(value) {
    this._html = String(value);
    this.replaceChildren();
  }

  append(...children) {
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      if (child instanceof Element) child.parentElement = this;
      this.children.push(child);
    }
  }
  appendChild(child) { this.append(child); return child; }
  replaceChildren(...children) {
    for (const child of this.children) if (child instanceof Element) child.parentElement = null;
    this.children = [];
    this._text = "";
    this.append(...children);
  }
  replaceWith(replacement) {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index < 0) return;
    this.parentElement.replaceChildren(...siblings.slice(0, index), replacement, ...siblings.slice(index + 1));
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
  async dispatch(type, properties = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      ...properties,
    };
    await Promise.all((this.listeners.get(type) || []).map((listener) => listener(event)));
    return event;
  }
  dispatchSync(type) {
    const event = { type, target: this, preventDefault() {}, stopPropagation() {} };
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
  click() { return this.dispatch("click"); }
  focus() { this.ownerDocument.activeElement = this; this.dispatchSync("focus"); }
  blur() { this.dispatchSync("blur"); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchSync("close"); }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  removeAttribute(name) { delete this.attributes[name]; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  scrollIntoView() {}

  matches(selector) {
    if (selector.startsWith(".")) return String(this.className || "").split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    const attribute = selector.match(/^\[([^\]=]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
    if (attribute) {
      const [, name, value] = attribute;
      const actual = this.attributes[name] ?? (name.startsWith("data-") ? this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] : undefined);
      return actual !== undefined && (value === undefined || String(actual) === value);
    }
    return this.tagName === selector.toLowerCase();
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches?.(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    const parts = selector.trim().split(/\s+/);
    let candidates = descendants(this);
    for (let index = 0; index < parts.length; index++) {
      candidates = candidates.filter((node) => node.matches(parts[index]));
      if (index < parts.length - 1) candidates = candidates.flatMap(descendants);
    }
    return candidates;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function descendants(parent) {
  return parent.children.flatMap((child) => child instanceof Element ? [child, ...descendants(child)] : []);
}

function documentStub() {
  const document = { activeElement: null };
  document.body = new Element("body");
  document.body.ownerDocument = document;
  document.createElement = (tag) => {
    const element = new Element(tag);
    element.ownerDocument = document;
    return element;
  };
  return document;
}

function loadBrowser(file, { fetch = async () => json({}), globals = {} } = {}) {
  const document = documentStub();
  const filename = path.resolve(__dirname, "../public/js", file);
  const sandbox = { module: { exports: {} }, document, fetch, setTimeout, clearTimeout, ...globals };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), sandbox, { filename });
  return { api: sandbox.module.exports, document, sandbox };
}

function json(body, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

function find(root, predicate) {
  return descendants(root).find(predicate) || null;
}

function button(root, text) {
  return find(root, (node) => node.tagName === "button" && node.textContent === text);
}

function agentSettingsApi() {
  return {
    urls: {
      agents: "/agents",
      agentsRescan: "/agents/rescan",
      agentTokens: () => "/agent-tokens",
      harness: (id) => `/agents/${id}`,
      harnessCheck: (id) => `/agents/${id}/check`,
      harnessAuthenticate: (id) => `/agents/${id}/authenticate`,
      harnesses: "/agents",
      agentsSettings: "/agents/settings",
      agentTokenRevoke: (id) => `/agent-tokens/${id}/revoke`,
    },
  };
}

function settingsOverview(harnesses = [], agents = []) {
  return {
    harnesses,
    registry: { source: "snapshot", agents, network: true },
    settings: { concurrency: 1, timeoutMinutes: 30, keepRuns: 10, idleMinutes: 5 },
  };
}

async function renderSettings(browser, container = new Element("main")) {
  await browser.api.render(container, { id: "agents" }, {
    el: (tag, props, children) => {
      const element = new Element(tag, props, children);
      element.ownerDocument = browser.document;
      return element;
    },
    t: (key, params) => params ? `${key} ${Object.values(params).join(" ")}` : key,
    Api: agentSettingsApi(),
    heading: () => [],
    isCurrent: () => true,
    formatInstant: (value) => value,
    errorText: (error) => error.message,
  });
  return container;
}

function runHooks(overrides = {}) {
  return {
    t: (key) => key,
    Api: {
      urls: {
        agentRun: (id) => `/runs/${id}`,
        agentRunEvents: (id, after) => `/runs/${id}/events?after=${after}`,
        agentRunAction: (id, action) => `/runs/${id}/actions/${action}`,
        agentRunPermission: (id, permission) => `/runs/${id}/permissions/${permission}`,
        agentRunLog: (id, { download } = {}) => `/runs/${id}/log${download ? "?download=1" : ""}`,
      },
      runPageUrl: (startupId, id) => `/s/${startupId}/agents/${id}`,
    },
    renderMarkdown: (text) => text,
    formatTimestamp: (value) => value || "",
    ...overrides,
  };
}

function delegatedTarget(selector, dataset = {}) {
  const target = { dataset };
  target.closest = (wanted) => wanted === selector ? target : null;
  return target;
}

class EventSourceStub {
  constructor(url) {
    this.url = url;
    this.closed = false;
    this.listeners = new Map();
    EventSourceStub.sources.push(this);
  }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  close() { this.closed = true; }
  emit(type, event) { this.listeners.get(type)?.({ data: JSON.stringify(event) }); }
}
EventSourceStub.sources = [];

class AgentsContainer extends Element {
  constructor() { super("div"); }
  set innerHTML(value) {
    this._html = String(value);
    this.replaceChildren();
    if (this._html.includes('class="agents-page"')) {
      this.list = new Element("section");
      this.runHolder = new Element("section");
      this.stopAll = new Element("button");
      this.append(this.list, this.runHolder, this.stopAll);
    } else this.list = this.runHolder = this.stopAll = null;
  }
  querySelector(selector) {
    if (selector === ".agents-page") return this._html.includes('class="agents-page"') ? this : null;
    if (selector === ".agents-list") return this.list;
    if (selector === ".agents-run-holder") return this.runHolder;
    if (selector === "[data-agents-action=stop-all]") return this.stopAll;
    return super.querySelector(selector);
  }
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (predicate()) return;
    await new Promise(setImmediate);
  }
  assert.fail("expected browser UI did not appear");
}

test("Run with submits the selected model and keeps the prompt text escaped", async () => {
  const calls = [];
  const browser = loadBrowser("agents-page.js", {
    fetch: async (url, options = {}) => {
      calls.push({ url, ...options });
      return json(url === "/api/agents"
        ? { harnesses: [{ id: "agent-1", name: "Agent", models: [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }], defaultModel: "model-a" }] }
        : { run: { id: "run-1" } });
    },
  });
  const hooks = {
    t: (key) => key,
    Api: {
      urls: { agents: "/api/agents" },
      startupApiUrl: (startupId, route) => `/api/s/${startupId}/${route}`,
    },
    startupId: "startup-1",
  };
  const pending = browser.api.openRunDialog({
    text: "Plan <two> & review",
    template: "template-1",
    values: { REGION: "EU" },
    unresolved: [],
    constraints: "Only EU",
    title: "Review plan",
    presetId: "preset-1",
    startupName: "Northwind",
  }, hooks);
  await waitFor(() => browser.document.body.querySelector(".agent-run-dialog"));
  const dialog = browser.document.body.querySelector(".agent-run-dialog");
  assert.match(dialog.innerHTML, /Plan &lt;two&gt; &amp; review/);
  await dialog.dispatch("change", { target: { name: "model", value: "model-b" } });
  assert.match(dialog.innerHTML, /value="model-b" selected/);
  await dialog.dispatch("submit");

  assert.equal((await pending).id, "run-1");
  assert.equal(calls[1].url, "/api/s/startup-1/agent-runs");
  assert.deepEqual(JSON.parse(calls[1].body), {
    harnessId: "agent-1",
    model: "model-b",
    effort: "",
    template: "template-1",
    values: { REGION: "EU" },
    title: "Review plan",
    presetId: "preset-1",
  });
});

test("Run dialog blocks unresolved prompts, lets a user open Settings without agents, and retries failed starts", async () => {
  let openedSettings = 0;
  const noAgents = loadBrowser("agents-page.js", {
    fetch: async () => json({ harnesses: [] }),
  });
  const basicHooks = {
    t: (key) => key,
    Api: { urls: { agents: "/api/agents" }, startupApiUrl: () => "/api/start-run" },
    startupId: "startup-1",
    openSettings: () => openedSettings++,
  };
  const emptyPending = noAgents.api.openRunDialog({ text: "Prompt", values: {}, unresolved: ["REGION"], placeholderLeft: true, constraints: "" }, basicHooks);
  await waitFor(() => noAgents.document.body.querySelector(".agent-run-dialog"));
  const emptyDialog = noAgents.document.body.querySelector(".agent-run-dialog");
  assert.match(emptyDialog.innerHTML, /agents\.dialog\.noAgents/);
  assert.match(emptyDialog.innerHTML, /agents\.dialog\.unresolved/);
  assert.match(emptyDialog.innerHTML, /prompts\.placeholderLeft/);
  assert.match(emptyDialog.innerHTML, /class="primary-button" disabled/);
  await emptyDialog.dispatch("click", { target: delegatedTarget("[data-dialog-action]", { dialogAction: "settings" }) });
  assert.equal(openedSettings, 1);
  assert.equal(await emptyPending, null);

  let starts = 0;
  const startBodies = [];
  const active = loadBrowser("agents-page.js", {
    fetch: async (url, options = {}) => {
      if (url === "/api/agents") return json({ harnesses: [
        { id: "router", name: "Router", models: [{ value: "openrouter/vendor/model", name: "Model" }], routingVariants: [":nitro", ":floor"], defaultModel: "openrouter/vendor/model", modelEfforts: { "openrouter/vendor/model": [{ value: "low", name: "Low" }] }, effortByModel: { "openrouter/vendor/model": "low" } },
        { id: "other", name: "Other", models: [{ value: "other-a", name: "Other A" }, { value: "other-b", name: "Other B" }], defaultModel: "other-a", effortByModel: { "other-b": "medium" } },
      ] });
      starts++;
      startBodies.push(JSON.parse(options.body));
      return starts === 1 ? json({ message: "Temporary start failure" }, false, 503) : json({ run: { id: "run-retry" } });
    },
  });
  const pending = active.api.openRunDialog({
    text: "Find grants", template: "template", values: {}, unresolved: [], placeholderLeft: false, constraints: "Only EU", title: "Research", presetId: "preset", startupName: "Northwind",
  }, basicHooks);
  await waitFor(() => active.document.body.querySelector(".agent-run-dialog"));
  const dialog = active.document.body.querySelector(".agent-run-dialog");
  assert.match(dialog.innerHTML, /name="routing"/);
  assert.match(dialog.innerHTML, /name="effort"/);
  await dialog.dispatch("change", { target: { name: "routing", value: ":floor" } });
  assert.match(dialog.innerHTML, /openrouter\/vendor\/model:floor/);
  await dialog.dispatch("change", { target: { name: "harness", value: "other" } });
  await dialog.dispatch("change", { target: { name: "model", value: "other-b" } });
  await dialog.dispatch("change", { target: { name: "effort", value: "high" } });
  await dialog.dispatch("submit");
  assert.match(dialog.innerHTML, /value="high" selected/);
  assert.match(dialog.innerHTML, /Temporary start failure/);
  await dialog.dispatch("submit");
  assert.equal((await pending).id, "run-retry");
  assert.equal(starts, 2);
  assert.deepEqual(startBodies[0], { harnessId: "other", model: "other-b", effort: "high", template: "template", values: {}, title: "Research", presetId: "preset" });
});

test("Runs can switch scope, stop after confirmation, and open Settings", async () => {
  const calls = [];
  const sourceStart = EventSourceStub.sources.length;
  let stopConfirmed = false;
  const browser = loadBrowser("agents-page.js", {
    fetch: async (url, options = {}) => {
      calls.push({ url, ...options });
      if (options.method === "POST") return json({ ok: true });
      if (url === "/runs/all-1") return json({ run: { id: "all-1", startupId: "other", status: "done", title: "Across startups", changes: [], permissions: [] }, live: false, canMessage: false });
      return json(url === "/runs"
        ? { runs: [{ id: "all-1", startupId: "other", title: "Across startups", status: "done" }], counts: { running: 0, waiting: 0 } }
        : { runs: [{ id: "local-1", startupId: "startup-1", title: "Draft <plan>", status: "running" }], counts: { running: 1, waiting: 0 } });
    },
    globals: { StartupTrackerDialog: { confirm: async () => stopConfirmed }, EventSource: EventSourceStub },
  });
  const counts = [];
  let settingsOpened = 0;
  const base = runHooks();
  const container = new AgentsContainer();
  const page = browser.api.create(container, {
    ...base,
    startupId: "startup-1",
    Api: { ...base.Api, urls: { ...base.Api.urls, agentRuns: (id) => id ? `/runs/${id}` : "/runs", agentRunsStopAll: "/runs/stop-all" } },
    onCounts: (value) => counts.push(value),
    openSettings: () => settingsOpened++,
  });
  page.render();
  await waitFor(() => container.list?.innerHTML.includes("local-1"));
  assert.match(container.list.innerHTML, /Draft &lt;plan&gt;/);
  assert.equal(container.stopAll.disabled, false);
  assert.deepEqual(counts.at(-1), { running: 1, waiting: 0 });

  await container.dispatch("click", { target: delegatedTarget("[data-agents-action]", { agentsAction: "settings" }) });
  assert.equal(settingsOpened, 1);
  await container.dispatch("change", { target: { checked: true, matches: (selector) => selector === "[data-agents-all]" } });
  await waitFor(() => container.list?.innerHTML.includes("all-1"));
  assert.match(container.list.innerHTML, /other/);
  assert.equal(container.stopAll.disabled, true);

  await container.dispatch("click", { target: delegatedTarget("[data-agents-action]", { agentsAction: "stop-all" }) });
  assert.equal(calls.some((call) => call.url === "/runs/stop-all"), false, "declining the warning does not stop runs");
  stopConfirmed = true;
  await container.dispatch("click", { target: delegatedTarget("[data-agents-action]", { agentsAction: "stop-all" }) });
  assert.equal(calls.some((call) => call.url === "/runs/stop-all" && call.method === "POST"), true);
  page.openRun("all-1");
  await waitFor(() => page.runId === "all-1");
  await waitFor(() => EventSourceStub.sources.length > sourceStart);
  page.destroy();
  assert.equal(EventSourceStub.sources.at(-1).closed, true);
});

test("A live run keeps its conversation, permissions, changes, log and follow-up actions connected", async () => {
  const calls = [];
  const frames = [];
  const sourceStart = EventSourceStub.sources.length;
  let runAgain = 0;
  let imported = "";
  let importCalls = 0;
  let openedRecord = [];
  let closed = 0;
  let currentRun = {
    id: "run-1", startupId: "startup-1", title: "Research", status: "running", createdAt: "2026-11-19T10:00:00Z",
    startedAt: "2026-11-19T10:00:00Z", prompt: "Find <grants>", harness: { name: "Agent", commandLine: "agent --safe", policy: "ask" }, model: "model-a", effort: "low",
    changes: [{ id: "record-1", kind: "mk", event: "created", after: { platform: "Campaign" } }],
    permissions: [{ id: "permission-1", kind: "edit", title: "Edit campaign", decision: "", options: [{ optionId: "allow-once", kind: "allow_once", name: "Allow once" }], at: "2026-11-19T10:00:01Z" }],
    jsonFallback: "{\"results\":[]}",
  };
  const browser = loadBrowser("agents-page.js", {
    fetch: async (url, options = {}) => {
      calls.push({ url, ...options });
      if (url === "/runs/run-1/log?download=1" || url === "/runs/run-1/log") return { text: async () => "{\"at\":\"2026-11-19T10:00:02Z\",\"kind\":\"rpc\",\"direction\":\"out\",\"text\":\"logged\"}" };
      if (url === "/runs/run-1") return json({ run: currentRun, live: currentRun.status === "running", canMessage: true });
      return json({ ok: true });
    },
    globals: {
      EventSource: EventSourceStub,
      requestAnimationFrame: (callback) => { frames.push(callback); return frames.length; },
      StartupTrackerDialog: { confirm: async () => true },
      FormData: class { get(name) { return name === "text" ? "  follow up  " : ""; } },
    },
  });
  const holder = new Element("section");
  const page = browser.api.createRunView(holder, runHooks({
    startupId: "startup-1",
    onClose: () => closed++,
    runAgain: () => runAgain++,
    openImport: (text) => { importCalls++; imported = text; },
    openRecord: (...record) => { openedRecord = record; },
  }));
  await page.open("run-1");
  assert.match(holder.innerHTML, /Research/);
  assert.equal(EventSourceStub.sources.length, sourceStart + 1);

  const source = EventSourceStub.sources.at(-1);
  source.emit("chunk", { seq: 1, type: "chunk", data: { role: "agent", text: "First answer" } });
  frames.shift()();
  assert.match(holder.innerHTML, /First answer/);
  source.listeners.get("chunk")({ data: "not json" });

  const clickTab = async (tab) => holder.dispatch("click", { target: delegatedTarget("[data-run-tab]", { runTab: tab }) });
  const clickAction = async (action, data = {}) => holder.dispatch("click", { target: delegatedTarget("[data-run-action]", { runAction: action, ...data }) });
  await clickTab("prompt");
  assert.match(holder.innerHTML, /agent --safe/);
  assert.match(holder.innerHTML, /Find &lt;grants&gt;/);
  await clickTab("changes");
  assert.match(holder.innerHTML, /record-1/);
  await clickAction("open-record", { kind: "mk", id: "record-1" });
  assert.deepEqual(openedRecord, ["mk", "record-1"]);
  await clickTab("permissions");
  assert.match(holder.innerHTML, /Allow once/);
  const permissionCalls = calls.length;
  await clickAction("answer", { request: "permission-1", option: "allow-once" });
  await waitFor(() => calls.length > permissionCalls);
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(calls.find((call) => call.url.endsWith("/permissions/permission-1")).body), { optionId: "allow-once" });

  await clickTab("log");
  await waitFor(() => holder.innerHTML.includes("logged"));
  const form = { reset() { this.didReset = true; }, closest: (selector) => selector === "[data-run-form=message]" ? form : null };
  await holder.dispatch("submit", { target: form });
  assert.equal(form.didReset, true);
  assert.deepEqual(JSON.parse(calls.find((call) => call.url.endsWith("/actions/message")).body), { text: "follow up" });
  await clickAction("cancel");
  await waitFor(() => calls.some((call) => call.url.endsWith("/actions/cancel")));
  await new Promise(setImmediate);
  assert.equal(calls.some((call) => call.url.endsWith("/actions/cancel")), true);

  currentRun = { ...currentRun, status: "done" };
  const refreshes = calls.filter((call) => call.url === "/runs/run-1").length;
  EventSourceStub.sources.at(-1).emit("status", { seq: 2, type: "status", data: { status: "done", jsonFallback: true } });
  await waitFor(() => calls.filter((call) => call.url === "/runs/run-1").length > refreshes);
  while (frames.length) frames.shift()();
  assert.match(holder.innerHTML, /data-run-action="import"/);
  await clickAction("import");
  assert.equal(importCalls, 1);
  assert.equal(imported, currentRun.jsonFallback);
  await clickAction("again");
  assert.equal(runAgain, 1);
  await clickTab("changes");
  await clickAction("undo");
  await waitFor(() => calls.some((call) => call.url.endsWith("/actions/undo")));
  await new Promise(setImmediate);
  assert.equal(calls.some((call) => call.url.endsWith("/actions/undo")), true);
  await clickAction("close");
  assert.equal(page.runId, "");
  assert.equal(closed, 1);
  assert.equal(EventSourceStub.sources.at(-1).closed, true);
});

test("The agent run badge refreshes faster during work and recovers from request failures", async () => {
  const calls = [];
  const timers = [];
  const cleared = [];
  const counts = [];
  const browser = loadBrowser("agents-page.js", {
    fetch: async (url) => {
      calls.push(url);
      if (calls.length === 1) return json({ counts: { running: 1, waiting: 2 } });
      if (calls.length === 2) return json({ counts: { running: 0, waiting: 0 } });
      throw new Error("offline");
    },
    globals: {
      setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; },
      clearTimeout: (id) => cleared.push(id),
    },
  });
  const watch = browser.api.watchCounts({ Api: { urls: { agentRunCounts: "/runs?countsOnly=1" } } }, (value) => counts.push(value));
  await waitFor(() => timers.length === 1);
  assert.equal(calls[0], "/runs?countsOnly=1");
  assert.equal(timers[0].delay, 5000);
  watch.now();
  await waitFor(() => timers.length === 2);
  assert.deepEqual(cleared, [1]);
  assert.equal(timers[1].delay, 60000);
  timers[1].callback();
  await waitFor(() => timers.length === 3);
  assert.equal(counts.length, 2, "a failed poll leaves the last badge values alone");
  assert.equal(timers[2].delay, 60000);
});

test("Settings validates launch fields, then confirms and saves the previewed command", async () => {
  const harness = { id: "custom-1", name: "Custom", kind: "custom", command: "node agent.js", commandLine: "node agent.js", args: [], env: {}, policy: "ask" };
  const calls = [];
  const browser = loadBrowser("agents-settings.js", {
    fetch: async (url, options = {}) => {
      calls.push({ url, ...options });
      if (url === "/agents") return json({
        harnesses: [harness],
        registry: { source: "snapshot", agents: [], network: false },
        settings: { concurrency: 1, timeoutMinutes: 30, keepRuns: 10, idleMinutes: 5 },
      });
      if (url === "/agent-tokens") return json({ tokens: [] });
      if (url === "/agents/custom-1" && options.method === "PATCH") {
        const body = JSON.parse(options.body);
        if (!body.confirmed) return json({ code: "confirmNeeded", error: "Confirmation required", preview: "node agent.js --name 'two words'" }, false, 409);
        return json({ harness: { ...harness, ...body } });
      }
      throw new Error(`Unexpected request: ${options.method || "GET"} ${url}`);
    },
  });
  const container = await renderSettings(browser);

  const card = container.querySelector(".agent-harness");
  card.querySelector("textarea").value = "not-an-assignment";
  card.querySelector(".agent-options").querySelectorAll("input")[2].value = '--name "two words"';
  const invalidSave = find(card, (node) => node.tagName === "button" && node.textContent === "settings.agents.saveLaunch");
  assert.ok(invalidSave, JSON.stringify(descendants(card).filter((node) => node.tagName === "button").map((node) => node.textContent)));
  await invalidSave.click();
  assert.equal(calls.filter((call) => call.method === "PATCH").length, 0, "invalid environment lines are rejected before a request");
  assert.match(container.querySelector('[role="alert"]').textContent, /not-an-assignment/);

  const refreshedCard = container.querySelector(".agent-harness");
  refreshedCard.querySelector("textarea").value = "API_KEY=abc=def";
  refreshedCard.querySelector(".agent-options").querySelectorAll("input")[2].value = '--name "two words"';
  const save = find(refreshedCard, (node) => node.tagName === "button" && node.textContent === "settings.agents.saveLaunch");
  const pending = save.click();
  await waitFor(() => browser.document.body.querySelector(".agent-command-dialog"));
  const dialog = browser.document.body.querySelector(".agent-command-dialog");
  assert.equal(dialog.querySelector("pre").textContent, "node agent.js --name 'two words'");
  await dialog.querySelector(".primary-button").click();
  await pending;

  const updates = calls.filter((call) => call.method === "PATCH").map((call) => JSON.parse(call.body));
  assert.deepEqual(updates, [
    { args: ["--name", "two words"], env: { API_KEY: "abc=def" }, command: "node agent.js", confirmed: false },
    { args: ["--name", "two words"], env: { API_KEY: "abc=def" }, command: "node agent.js", confirmed: true },
  ]);
});

test("Settings model selection, consent checks, missing-model guidance, authentication and block override work", async () => {
  let harnesses = [
    { id: "agent-1", name: "Model agent", kind: "npx", command: "agent", commandLine: "agent", args: [], env: {}, policy: "ask", defaultModel: "model-a", models: [{ value: "model-a", name: "Alpha" }, { value: "model-b", name: "Beta" }] },
    { id: "agent-2", name: "Login agent", kind: "binary", command: "login-agent", commandLine: "login-agent", args: [], env: {}, policy: "research", blocked: true, lastCheck: { state: "needs-login", authMethods: [{ id: "oauth", type: "browser", name: "Browser" }, { id: "terminal", type: "terminal", name: "Terminal", command: "login-agent auth" }] } },
  ];
  const calls = [];
  const confirmations = [];
  const browser = loadBrowser("agents-settings.js", {
    fetch: async (url, options = {}) => {
      calls.push({ url, ...options });
      if (url === "/agents") return json(settingsOverview(harnesses));
      if (url === "/agent-tokens") return json({ tokens: [] });
      if (url === "/agents/agent-1" && options.method === "PATCH") {
        harnesses[0] = { ...harnesses[0], ...JSON.parse(options.body) };
        return json({ harness: harnesses[0] });
      }
      if (url === "/agents/agent-1/check") {
        const body = JSON.parse(options.body);
        const state = body.consent || body.testPrompt ? "ready" : "consent-needed";
        harnesses[0] = { ...harnesses[0], lastCheck: { state } };
        return json({ harness: harnesses[0], check: body.consent ? { state } : { state, package: "agent-runtime" } });
      }
      if (url === "/agents/agent-2/authenticate") {
        harnesses[1] = { ...harnesses[1], lastCheck: { state: "ready" } };
        return json({ harness: harnesses[1], check: { state: "ready" } });
      }
      if (url === "/agents/agent-2" && options.method === "PATCH") {
        harnesses[1] = { ...harnesses[1], ...JSON.parse(options.body), blocked: false };
        return json({ harness: harnesses[1] });
      }
      if (url === "/agents/agent-2/check") return json({ harness: harnesses[1], check: { state: "ready" } });
      throw new Error(`Unexpected request: ${options.method || "GET"} ${url}`);
    },
    globals: { StartupTrackerDialog: { confirm: async (message) => { confirmations.push(message); return true; } } },
  });
  const container = await renderSettings(browser);

  const modelCard = container.querySelector(".agent-harness");
  const modelInput = modelCard.querySelector(".agent-model-picker input");
  modelInput.focus();
  modelInput.value = "Beta";
  await modelInput.dispatch("input");
  assert.equal(modelCard.querySelector('[role="option"]').textContent, "Beta · model-b");
  await modelCard.querySelector('[role="option"]').click();
  await waitFor(() => calls.some((call) => call.url === "/agents/agent-1" && call.method === "PATCH"));
  await waitFor(() => container.querySelector(".agent-harness").querySelector(".agent-model-picker input").value === "model-b");

  await button(container.querySelector(".agent-harness"), "settings.agents.check").click();
  assert.deepEqual(calls.filter((call) => call.url === "/agents/agent-1/check").map((call) => JSON.parse(call.body)), [
    { testPrompt: false, consent: false },
    { testPrompt: false, consent: true },
  ]);
  assert.equal(confirmations.length, 1);
  await button(container.querySelector(".agent-harness"), "settings.agents.testPrompt").click();
  assert.deepEqual(JSON.parse(calls.filter((call) => call.url === "/agents/agent-1/check").at(-1).body), { testPrompt: true, consent: false });

  const loginCard = find(container, (node) => node.className === "agent-harness" && node.dataset.state === "needs-login");
  await button(loginCard, "settings.agents.testPrompt").click();
  assert.equal(calls.some((call) => call.url === "/agents/agent-2/check"), false, "a test prompt needs a model first");
  assert.equal(browser.document.activeElement.dataset.focus, "default-model:agent-2");
  assert.ok(find(loginCard, (node) => node.tagName === "code" && node.textContent === "login-agent auth"));
  await find(loginCard, (node) => node.tagName === "button" && node.textContent.startsWith("settings.agents.authenticate")).click();
  assert.deepEqual(JSON.parse(calls.find((call) => call.url === "/agents/agent-2/authenticate").body), { methodId: "oauth" });
  const readyLoginCard = find(container, (node) => node.className === "agent-harness" && node.dataset.state === "ready" && node.querySelector(".settings-error"));
  await button(readyLoginCard, "settings.agents.override").click();
  assert.deepEqual(JSON.parse(calls.find((call) => call.url === "/agents/agent-2" && call.method === "PATCH").body), { overrideBlock: true, confirmed: false });
  assert.equal(harnesses[1].blocked, false);
});

test("Settings searches and adds registry/custom agents, rescans, saves run limits and revokes tokens", async () => {
  let harnesses = [];
  const registryAgent = { id: "registry-agent", name: "Registry Agent", description: "A test adapter", kind: "npx", version: "1.2.3", available: true, adapter: true };
  const token = { id: "token-1", label: "Prompt token", startupId: "startup-1", scope: "prompt", active: true, expiresAt: "2026-12-01" };
  const calls = [];
  const browser = loadBrowser("agents-settings.js", {
    fetch: async (url, options = {}) => {
      calls.push({ url, ...options });
      if (url === "/agents" && options.method === "POST") {
        const body = JSON.parse(options.body);
        if (!body.confirmed) return json({ preview: body.registryId ? "npm exec registry-agent" : "custom-agent --flag" });
        const harness = body.registryId
          ? { id: "added-registry", name: "Registry Agent", registryId: body.registryId, kind: "npx", command: "npm exec registry-agent", commandLine: "npm exec registry-agent", args: [], env: {}, policy: "ask", models: [] }
          : { id: "added-custom", name: body.name || "Custom agent", kind: "custom", command: body.custom.command, commandLine: body.custom.command, args: body.custom.args, env: {}, policy: "ask", models: [] };
        harnesses.push(harness);
        return json({ harness });
      }
      if (url === "/agents/rescan" && options.method === "POST") return json(settingsOverview(harnesses, [registryAgent]));
      if (url === "/agents" && options.method === "GET") return json(settingsOverview(harnesses, [registryAgent]));
      if (url === "/agent-tokens") return json({ tokens: [token] });
      if (url === "/agents/settings" && options.method === "PUT") {
        const { settings } = JSON.parse(options.body);
        return json({ settings });
      }
      if (url === "/agent-tokens/token-1/revoke") { token.active = false; return json({}); }
      throw new Error(`Unexpected request: ${options.method || "GET"} ${url}`);
    },
  });
  const container = await renderSettings(browser);

  const search = container.querySelectorAll("input").find((input) => input.type === "search");
  search.value = "Registry";
  await search.dispatch("input");
  const addRegistry = button(container.querySelector(".agent-registry-list"), "settings.agents.add");
  const adding = addRegistry.click();
  await waitFor(() => browser.document.body.querySelector(".agent-command-dialog"));
  assert.equal(browser.document.body.querySelector(".agent-command-dialog").querySelector(".agent-warning").textContent, "settings.agents.warning");
  await browser.document.body.querySelector(".agent-command-dialog").querySelector(".text-button").click();
  await adding;
  assert.equal(calls.filter((call) => call.method === "POST").length, 1, "canceling the preview does not add the agent");

  const addAgain = button(container.querySelector(".agent-registry-list"), "settings.agents.add");
  const addingAgain = addAgain.click();
  await waitFor(() => browser.document.body.querySelector(".agent-command-dialog"));
  await browser.document.body.querySelector(".agent-command-dialog").querySelector(".primary-button").click();
  await addingAgain;
  assert.equal(harnesses.length, 1);
  assert.equal(harnesses[0].registryId, "registry-agent");
  await button(container, "settings.agents.rescan").click();
  assert.equal(calls.some((call) => call.url === "/agents/rescan" && call.method === "POST"), true);

  const customBlock = find(container, (node) => node.tagName === "h4" && node.textContent === "settings.agents.customTitle").parentElement;
  const customInputs = customBlock.querySelectorAll("input");
  customInputs.find((input) => input.placeholder === "my-agent").value = "custom-agent";
  customInputs.find((input) => input.placeholder === "--acp").value = '--flag "two words"';
  const addCustom = button(customBlock, "settings.agents.add");
  const customAdding = addCustom.click();
  await new Promise(setImmediate);
  assert.ok(browser.document.body.querySelector(".agent-command-dialog"), JSON.stringify({ calls: calls.map((call) => [call.url, call.method, call.body]), errors: container.querySelectorAll('[role="alert"]').map((node) => node.textContent) }));
  await browser.document.body.querySelector(".agent-command-dialog").querySelector(".primary-button").click();
  await customAdding;
  assert.deepEqual(JSON.parse(calls.filter((call) => call.method === "POST").at(-1).body), {
    custom: { command: "custom-agent", args: ["--flag", "two words"] },
    name: "",
    confirmed: true,
    preview: false,
  });

  const runSettings = find(container, (node) => node.tagName === "h4" && node.textContent === "settings.agents.runsTitle").parentElement;
  const numbers = runSettings.querySelectorAll("input");
  [2, 45, 25, 8].forEach((value, index) => { numbers[index].value = String(value); });
  await button(runSettings, "settings.agents.saveRuns").click();
  assert.deepEqual(JSON.parse(calls.find((call) => call.url === "/agents/settings").body), { settings: { concurrency: 2, timeoutMinutes: 45, keepRuns: 25, idleMinutes: 8 } });
  await button(container.querySelector(".agent-token-list"), "settings.agents.revoke").click();
  assert.equal(calls.some((call) => call.url === "/agent-tokens/token-1/revoke"), true);
  assert.equal(token.active, false);
});
