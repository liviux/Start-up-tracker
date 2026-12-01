"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { startServer } = require("./helpers/server");
const { browserFetch, sendJson } = require("./helpers/api");

test("exchange-rate API reads its cache offline and reports invalid or unavailable pairs", async () => {
  const server = await startServer({ env: { STARTUP_TRACKER_OFFLINE: "0" } });
  try {
    const cacheFile = path.join(server.home, "cache", "exchange-rates.json");
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({
      "USD:RON": {
        from: "USD",
        to: "RON",
        rate: 4.97,
        date: "2026-11-18",
        source: "Frankfurter",
        sourceUrl: "https://frankfurter.dev/",
        fetchedAt: new Date().toISOString(),
      },
    }));
    assert.equal((await sendJson(`${server.url}api/settings`, "PATCH", { settings: { network: false } })).status, 200);

    const cachedResponse = await browserFetch(`${server.url}api/exchange-rate?from=usd&to=ron`);
    assert.equal(cachedResponse.status, 200);
    assert.deepEqual((await cachedResponse.json()).rate, {
      from: "USD",
      to: "RON",
      rate: 4.97,
      date: "2026-11-18",
      source: "Frankfurter",
      sourceUrl: "https://frankfurter.dev/",
      fetchedAt: JSON.parse(fs.readFileSync(cacheFile, "utf8"))["USD:RON"].fetchedAt,
      cached: true,
    });

    const invalidResponse = await browserFetch(`${server.url}api/exchange-rate?from=US&to=RON`);
    assert.equal(invalidResponse.status, 400);
    assert.equal((await invalidResponse.json()).error, "badCurrencyPair");

    const unavailableResponse = await browserFetch(`${server.url}api/exchange-rate?from=EUR&to=RON`);
    assert.equal(unavailableResponse.status, 503);
    assert.equal((await unavailableResponse.json()).error, "rateUnavailable");
  } finally {
    await server.stop();
  }
});
