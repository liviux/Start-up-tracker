"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const filename = require.resolve("../public/js/settings-store");
const source = fs.readFileSync(filename, "utf8");

test("settings load, save, cache and notify subscribers", async () => {
  const values = new Map([["startup-tracker-settings", JSON.stringify({ appName: "Cached" })]]);
  const events = new EventTarget();
  const calls = [];
  const context = {
    localStorage: { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    CustomEvent,
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      return { ok: true, json: async () => ({ settings: { appName: options.method === "GET" ? "Server" : "Saved" } }) };
    },
  };
  vm.runInNewContext(source, context, { filename });
  const Settings = context.StartupTrackerSettings;

  assert.equal(Settings.get().appName, "Cached");
  assert.equal(Settings.get("appName"), "Cached");
  const appearance = Settings.get("appearance");
  appearance.theme = "changed";
  assert.notEqual(Settings.get("appearance").theme, "changed");
  const changes = [];
  const unsubscribe = Settings.subscribe((current, previous) => changes.push([current.appName, previous.appName]));
  assert.equal((await Settings.load()).appName, "Server");
  await Settings.load();
  assert.equal(calls.length, 1, "load reuses its request");
  assert.equal((await Settings.save({ appName: "Saved" })).appName, "Saved");
  assert.deepEqual(JSON.parse(calls[1].body), { settings: { appName: "Saved" }, origin: "ui" });
  assert.equal(JSON.parse(values.get(Settings.STORAGE_KEY)).appName, "Saved");
  assert.deepEqual(changes, [["Server", "Cached"], ["Saved", "Server"]]);
  unsubscribe();
  await Settings.load({ force: true });
  assert.equal(calls.length, 3);
  assert.equal(changes.length, 2);
});

test("failed settings loads can be retried", async () => {
  let calls = 0;
  const context = { fetch: async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 400, json: async () => ({ message: "Invalid", field: "appName" }) };
    return { ok: true, json: async () => ({ settings: { appName: "Recovered" } }) };
  } };
  vm.runInNewContext(source, context, { filename });
  const Settings = context.StartupTrackerSettings;
  await assert.rejects(Settings.load({ force: true }), (error) => error.message === "Invalid" && error.status === 400 && error.field === "appName");
  assert.equal((await Settings.load()).appName, "Recovered");
  assert.equal(calls, 2);
});

test("blocked or damaged storage does not prevent settings from loading", async () => {
  for (const localStorage of [
    { getItem: () => "{", setItem: () => { throw new Error("blocked"); } },
    { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } },
  ]) {
    const context = { localStorage, fetch: async () => ({ ok: true, json: async () => ({ settings: { appName: "Server" } }) }) };
    vm.runInNewContext(source, context, { filename });
    const settings = context.StartupTrackerSettings;
    assert.equal(settings.get().appName, "Startup Tracker");
    assert.equal((await settings.load()).appName, "Server");
  }
});
