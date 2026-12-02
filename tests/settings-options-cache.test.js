"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../public/js/settings.js"), "utf8");

test("settings locale option lists reuse expensive Intl results without sharing mutable arrays", () => {
  const calls = [];
  const intl = {
    supportedValuesOf(kind) {
      calls.push(`values:${kind}`);
      return kind === "timeZone" ? ["Europe/Bucharest", "UTC"] : ["USD", "EUR"];
    },
    DisplayNames: class {
      constructor(_locales, { type }) { calls.push(`names:${type}`); this.type = type; }
      of(code) {
        if (this.type === "currency") return code === "USD" ? "US Dollar" : "Euro";
        return code === "RO" ? "Romania" : code;
      }
    },
  };
  const sandbox = { module: { exports: {} }, Intl: intl };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: "public/js/settings.js" });
  const panel = sandbox.module.exports;

  const zones = panel.timeZoneList();
  zones.pop();
  assert.ok(panel.timeZoneList().includes("UTC"));

  const currencies = panel.currencyOptions("en");
  currencies[0].name = "changed";
  assert.deepEqual(JSON.parse(JSON.stringify(panel.currencyOptions("en"))), [
    { code: "EUR", name: "Euro" },
    { code: "USD", name: "US Dollar" },
  ]);

  const countries = panel.countryOptions("en");
  countries[0].name = "changed";
  assert.deepEqual(JSON.parse(JSON.stringify(panel.countryOptions("en"))), [{ code: "RO", name: "Romania" }]);
  assert.deepEqual(calls, ["values:timeZone", "names:currency", "values:currency", "names:region"]);
});
