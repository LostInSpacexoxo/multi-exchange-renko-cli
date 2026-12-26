import assert from "node:assert/strict";
import test from "node:test";
import { agreement, buildBars, type Settings, signals } from "../src/bars.js";

const points = (...prices: number[]) =>
  prices.map((price, time) => ({ price, time, id: String(time) }));
test("gap, classic offset reversal, run and comparison", () => {
  const { bars } = buildBars(points(100, 130, 120, 100), { kind: "fixed", size: 10 });
  assert.deepEqual(
    bars.map((b) => [b.open, b.close, b.reversal, b.run]),
    [
      [100, 110, false, 1],
      [110, 120, false, 2],
      [120, 130, false, 3],
      [120, 110, true, 1],
      [110, 100, false, 2],
    ],
  );
  const s = signals(bars);
  assert.equal(s.at(-1)?.side, "sell");
  assert.deepEqual(agreement({ a: s.at(-1), b: s.at(-1), c: undefined }), {
    buy: [],
    sell: ["a", "b"],
  });
  assert.equal(
    buildBars(points(100, 110, 100), { kind: "fixed", size: 10, reversal: 1 }).bars.length,
    2,
  );
});
test("percentage compounds, decimal thresholds are inclusive", () => {
  assert.deepEqual(
    buildBars(points(100, 121), { kind: "percent", size: 10 }).bars.map((b) => b.close),
    [110, 121],
  );
  assert.equal(buildBars(points(0.1, 0.3), { kind: "fixed", size: 0.1 }).bars.length, 2);
});
test("ATR uses prior true ranges including gaps", () => {
  const candles = points(10, 14, 20).map((p) => ({ ...p, high: p.price + 1, low: p.price - 1 }));
  assert.equal(buildBars(candles, { kind: "atr", period: 2, size: 1 }).bars[0].size, 3.5);
});
test("Kagi waits for a confirmed turn and marks strength", () => {
  const { bars } = buildBars(points(100, 120, 115, 108, 90, 100, 130, 110), {
    kind: "kagi",
    size: 10,
  });
  assert.deepEqual(
    bars.map((b) => [b.close, b.time, b.strength]),
    [
      [120, 3, "yang"],
      [90, 5, "yin"],
      [130, 7, "yang"],
    ],
  );
  assert.equal(signals(bars)[0].side, "sell");
});
test("overlapping serialized batches, unordered and repeated prints", () => {
  const data = points(100, 120, 108, 80, 120, 143, 90);
  const configs: Settings[] = [
    { kind: "fixed", size: 10 },
    { kind: "percent", size: 5 },
    { kind: "kagi", size: 5 },
    { kind: "atr", size: 1, period: 2 },
  ];
  for (const config of configs) {
    const first = buildBars(data.slice(0, 4), config);
    const second = buildBars(data.slice(2), config, JSON.parse(JSON.stringify(first.state)));
    assert.deepEqual(
      { bars: [...first.bars, ...second.bars], state: second.state },
      buildBars([...data, ...data].reverse(), config),
    );
  }
  assert.throws(() => buildBars(data, { kind: "fixed", size: 0 }));
});
