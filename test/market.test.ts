import assert from "node:assert/strict";
import test from "node:test";
import { venues } from "../src/clients.js";
import { fetchMarket, fetchMarkets, fetchRules, symbolFor } from "../src/market.js";
import { fixtures, ts } from "./fixtures.js";
import { info, server } from "./server.js";

test("native symbols and isolation", async (t) => {
  assert.equal(symbolFor("kraken", "btc-usdt"), "XBTUSD");
  const http = await server();
  t.after(() => http.close());
  http.reply((r) => (r.url.includes("/api/v3/trades") ? fixtures.binance[0] : {}));
  const rows = await fetchMarkets("BTC", "trades", ["binance", "htx"]);
  assert.ok("points" in rows[0]);
  assert.ok("error" in rows[1]);
});
for (const venue of venues)
  test(`${venue} keyless prints, completed candles and increments`, async (t) => {
    const http = await server();
    t.after(() => http.close());
    let i = 0;
    http.reply((r) => {
      const type = r.body ? JSON.parse(r.body).type : "";
      return info[type] ?? fixtures[venue][i];
    });
    const result = await fetchMarket(venue, "BTC", "trades");
    assert.deepEqual(result.points, [{ price: 100, time: ts, id: "1" }]);
    i++;
    const c = await fetchMarket(venue, "BTC", "candles");
    assert.deepEqual(c.points, [
      { price: 100, time: ts + 60000, id: String(ts), high: 101, low: 99 },
    ]);
    i++;
    assert.deepEqual(await fetchRules(venue, "BTC", 100), { tick: "0.01", lot: "0.001" });
    assert.ok(http.calls.length >= 3);
    for (const req of http.calls)
      assert.doesNotMatch(Object.keys(req.headers).join(), /authorization|api-key|sign/i);
  });
