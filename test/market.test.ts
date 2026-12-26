import assert from "node:assert/strict";
import test from "node:test";
import { type Venue, venues } from "../src/clients.js";
import { fetchMarket, fetchMarkets, fetchRules, symbolFor } from "../src/market.js";
import { info, meta, server } from "./server.js";

const ts = 1700000040000,
  sec = ts / 1000,
  price = "100",
  high = "101",
  low = "99";
const row = [ts, "98", high, low, price, "1", "2", "3", "1"];
const kline = [sec, "1", price, high, low, "98", "1", true];
const fixtures: Record<Venue, unknown[]> = {
  binance: [
    [{ id: 1, time: ts, price }],
    [row],
    {
      symbols: [
        {
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.01" },
            { filterType: "LOT_SIZE", stepSize: "0.001" },
          ],
        },
      ],
    },
  ],
  bitget: [[{ tradeId: "1", ts, price }], [row], [{ pricePrecision: 2, quantityPrecision: 3 }]].map(
    (data) => ({ code: "00000", data }),
  ),
  bybit: [
    [{ execId: "1", time: ts, price }],
    [row],
    [{ priceFilter: { tickSize: "0.01" }, lotSizeFilter: { basePrecision: "0.001" } }],
  ].map((list) => ({ retCode: 0, result: { list } })),
  coinbase: [
    { trades: [{ trade_id: "1", time: new Date(ts).toISOString(), price }] },
    { candles: [{ start: sec, close: price, high, low }] },
    { price_increment: "0.01", base_increment: "0.001" },
  ],
  gateio: [
    [{ id: "1", create_time_ms: String(ts), price }],
    [kline, [...kline.slice(0, 7), false]],
    { precision: 2, amount_precision: 3 },
  ],
  htx: [
    [{ data: [{ "trade-id": 1, ts, price }] }],
    [{ id: sec, close: price, high, low }],
    [{ sc: "btcusdt", tpp: 2, tap: 3 }],
  ].map((data) => ({ status: "ok", data })),
  hyperliquid: [[{ tid: 1, time: ts, px: price }], [{ t: ts, c: price, h: high, l: low }], meta],
  kraken: [
    [[price, "1", sec, "b", "l", "", 1]],
    [
      [sec, ...row.slice(1)],
      [sec + 60, ...row.slice(1)],
    ],
    { tick_size: "0.01", lot_decimals: 3 },
  ].map((XBTUSD) => ({ error: [], result: { XBTUSD } })),
  kucoin: [
    [{ sequence: "1", time: ts * 1e6, price }],
    [[sec, "98", price, high, low, "1", "1"]],
    { priceIncrement: "0.01", baseIncrement: "0.001" },
  ].map((data) => ({ code: "200000", data })),
  okx: [[{ tradeId: "1", ts, px: price }], [row], [{ tickSz: "0.01", lotSz: "0.001" }]].map(
    (data) => ({ code: "0", msg: "", data }),
  ),
};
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
