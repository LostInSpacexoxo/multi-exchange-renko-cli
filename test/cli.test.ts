import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { command } from "../src/command.js";
import * as library from "../src/index.js";
import { render } from "../src/output.js";
import { fixtures } from "./fixtures.js";
import { server } from "./server.js";

const points = [100, 120, 100].map((price, i) => ({ price, time: i + 1, id: String(i) }));
test("ESM surface and CLI state replay", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "renko-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.json"),
    state = join(dir, "state.json");
  writeFileSync(file, JSON.stringify(points));
  const flags = [
    "--venue",
    "binance",
    "--input",
    file,
    "--source",
    "trades",
    "--kind",
    "fixed",
    "--size",
    "10",
    "--format",
    "json",
  ];
  const args = ["bars", ...flags, "--state", state];
  const rows = JSON.parse((await command(args)).output);
  assert.deepEqual(
    rows,
    library
      .buildBars(points, { kind: "fixed", size: 10 })
      .bars.map((b) => ({ ...b, venue: "binance", symbol: "BTCUSDT", source: "trades" })),
  );
  assert.equal((await command(args)).output, "[]");
  const [signal] = JSON.parse((await command(["signals", ...flags])).output);
  assert.equal(signal.side, "sell");
  assert.deepEqual(signal.agreement, ["binance"]);
  assert.equal((await command([...args, "--reversal", "1"])).code, 1);
  await assert.rejects(command(["execute", ...flags, "--live", "--confirm"]));
});
test("CLI plan and execution are keyless and dry", async (t) => {
  const http = await server();
  t.after(() => http.close());
  http.reply((r) => (r.url.includes("/trades") ? points : fixtures.binance[2]));
  for (const action of ["plan-order", "execute"]) {
    const r = await command([
      action,
      "--venue",
      "binance",
      "--source",
      "trades",
      "--kind",
      "fixed",
      "--size",
      "10",
      "--quantity",
      "0.1",
      "--format",
      "json",
    ]);
    const [row] = JSON.parse(r.output);
    assert.equal(row.status, "dry-run");
    assert.equal(row.notional, "10");
    assert.equal(row.checks.fresh, false);
  }
  assert.ok(http.calls.every((r) => r.method === "GET" && !r.headers["x-mbx-apikey"]));
});
test("CSV quotes cells, neutralizes formulas and preserves embedded quotes", () => {
  for (const prefix of ["=", "+", "-", "@", "\t", "  =", "\r", "\n"]) {
    const row = render([{ id: `${prefix}1,"x"` }], "csv");
    assert.ok(row.startsWith('"id"\r\n"\''));
    assert.ok(row.endsWith('1,""x"""'));
  }
  assert.equal(render([{ one: 1, two: 2 }], "table"), "one  two\n1    2");
});
test("startup rejects credentials and unconfirmed live requests without echoing arguments", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli.js"), ...args], {
      encoding: "utf8",
    });
  const bad = run("execute", "--api-key=should-never-print");
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr, /should-never-print/);
  const live = run("execute", "--live");
  assert.equal(live.status, 1);
  assert.match(live.stderr, /0\.1% builder fee/);
  assert.match(live.stderr, /--confirm/);
});
