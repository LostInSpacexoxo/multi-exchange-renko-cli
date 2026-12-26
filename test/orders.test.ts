import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { buildBars } from "../src/bars.js";
import { cancelOwned, execute, planOrder } from "../src/orders.js";
import { type Venue, venues } from "../src/venues.js";
import { fixtures } from "./fixtures.js";
import { info, type Request, server } from "./server.js";

const live = { live: true, confirm: true };
const orderId = "12345";
const responses: Record<Venue, unknown[]> = {
  binance: [{ orderId, status: "PARTIALLY_FILLED" }, { orderId }, { orderId, status: "CANCELED" }],
  bybit: [{ orderId }, { orderId }, { list: [{ orderId, orderStatus: "Cancelled" }] }].map(
    (result) => ({ retCode: 0, result }),
  ),
  bitget: [{ orderId }, { orderId }, [{ orderId, status: "cancelled" }]].map((data) => ({
    code: "00000",
    data,
  })),
  coinbase: [
    { success: true, success_response: { order_id: orderId } },
    { results: [{ success: true }] },
    { order: { order_id: orderId, status: "CANCELLED" } },
  ],
  gateio: [{ id: orderId, status: "open" }, { id: orderId }, { id: orderId, status: "cancelled" }],
  htx: [orderId, orderId, { id: orderId, state: "partial-canceled" }].map((data) => ({
    status: "ok",
    data,
  })),
  hyperliquid: [],
  kraken: [{ txid: [orderId] }, { count: 1 }, { [orderId]: { status: "closed" } }].map(
    (result) => ({ error: [], result }),
  ),
  kucoin: [{ orderId }, { orderId }, { id: orderId, active: false }].map((data) => ({
    code: "200000",
    data,
  })),
  okx: [
    { ordId: orderId, sCode: "0" },
    { ordId: orderId, sCode: "0" },
    { ordId: orderId, state: "canceled" },
  ].map((r) => ({ code: "0", msg: "", data: [r] })),
};
function fake(venue: Venue) {
  const prefix = venue.toUpperCase();
  process.env[`${prefix}_API_KEY`] = randomBytes(16).toString("hex");
  process.env[`${prefix}_API_SECRET`] =
    venue === "coinbase"
      ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ format: "pem", type: "pkcs8" })
          .toString()
      : randomBytes(32).toString("base64");
  process.env[`${prefix}_API_PASSPHRASE`] = randomBytes(8).toString("hex");
  process.env.HTX_ACCOUNT_ID = "42";
  process.env.HYPERLIQUID_PRIVATE_KEY = `0x${randomBytes(32).toString("hex")}`;
}
function request(venue: Venue, quantity = "0.1239", id = "3") {
  const bars = buildBars(
    [100, 110, 90].map((price, i) => ({
      price,
      time: Date.now() - 3 + i,
      id: i === 2 ? id : String(i),
    })),
    { kind: "fixed", size: 10 },
  ).bars;
  return { venue, asset: "BTC", bars, quantity };
}
async function setup(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "renko-"));
  process.env.HOME = path;
  const http = await server();
  t.after(() => {
    http.close();
    rmSync(path, { recursive: true, force: true });
  });
  return http;
}
function hyper(req: Request, fee = 100) {
  const { type, action } = JSON.parse(req.body);
  if (type === "maxBuilderFee") return fee;
  if (type === "orderStatus")
    return { status: "order", order: { status: "canceled", order: { oid: 12345 } } };
  if (type) return info[type];
  const statuses = action.type === "order" ? [{ resting: { oid: 12345 } }] : ["success"];
  return { status: "ok", response: { type: action.type, data: { statuses } } };
}
function verify(venue: Venue, req: Request, placing: boolean) {
  const { headers: h, body, url } = req;
  const payload = body.startsWith("{")
    ? JSON.parse(body)
    : Object.fromEntries(new URLSearchParams(body));
  const query = new URL(url, "http://localhost").searchParams;
  if (placing) {
    const order =
      payload.action?.orders?.[0] ?? payload.order_configuration?.limit_limit_gtc ?? payload;
    assert.equal(
      String(order.price ?? order.px ?? order.p ?? order.limit_price ?? query.get("price")),
      "90",
    );
    assert.equal(
      String(
        order.quantity ??
          order.qty ??
          order.base_size ??
          order.size ??
          order.s ??
          order.sz ??
          order.volume ??
          order.amount ??
          query.get("quantity"),
      ),
      "0.123",
    );
  } else {
    assert.ok(url.includes(orderId) || body.includes(orderId));
  }
  switch (venue) {
    case "binance":
      assert.ok(query.get("signature") || payload.signature);
      if (placing)
        assert.match(query.get("newClientOrderId") ?? payload.newClientOrderId, /^x-C5MUFJUJ/);
      else assert.ok(!query.has("newClientOrderId") && !payload.newClientOrderId);
      break;
    case "bitget":
      assert.ok(h["access-sign"]);
      assert.equal(h["x-channel-api-code"], "hbnni");
      break;
    case "bybit":
      assert.ok(h["x-bapi-sign"]);
      assert.equal(h["x-referer"], "bybitapinode");
      break;
    case "coinbase":
      assert.ok(h.authorization?.startsWith("Bearer "));
      assert.match(h["user-agent"] ?? "", /^cbnode\//);
      if (placing) assert.match(payload.client_order_id, /^cbnode/);
      break;
    case "gateio":
      assert.ok(h.sign);
      assert.equal(h["x-gate-channel-id"], "gateapinode");
      break;
    case "htx":
      assert.ok(query.get("Signature"));
      if (placing) {
        assert.equal(payload.channel_code, "AA8568bd0c");
        assert.match(payload["client-order-id"], /^AA8568bd0c/);
      } else assert.equal(payload.channel_code, undefined);
      break;
    case "hyperliquid":
      assert.ok(payload.signature?.r);
      if (placing)
        assert.deepEqual(payload.action.builder, {
          b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
          f: 100,
        });
      else assert.equal(payload.action.builder, undefined);
      break;
    case "kraken":
      assert.ok(h["api-sign"]);
      assert.equal(payload.broker, "AA56 N84G TOOP ELJQ");
      break;
    case "kucoin":
      assert.ok(h["kc-api-sign"] && h["kc-api-partner-sign"]);
      assert.equal(h["kc-api-partner"], "NODESDK");
      break;
    case "okx":
      assert.ok(h["ok-access-sign"]);
      assert.equal(payload.tag, "159881cb7207BCDE");
  }
}
for (const venue of venues)
  test(`${venue} signed limit and owned cancel through SDK`, async (t) => {
    const http = await setup(t);
    fake(venue);
    let i = 0;
    http.reply((r) =>
      venue === "hyperliquid" ? hyper(r) : i++ === 0 ? fixtures[venue][2] : responses[venue][i - 2],
    );
    const [result] = await execute([request(venue)], live);
    assert.equal(result.status, "open");
    assert.equal(result.quantity, "0.123");
    const dry = await cancelOwned(result.id);
    assert.equal(dry.orderId, orderId);
    const cancel = await cancelOwned(result.id, live);
    assert.equal(cancel.status, "closed");
    const calls = http.calls.filter((r) => r.url.endsWith("/exchange"));
    if (venue === "hyperliquid") {
      const actions = calls.map((r) => JSON.parse(r.body).action);
      assert.ok(actions.some((a) => a.type === "setReferrer" && a.code === "SIEBLY"));
      verify(venue, calls[actions.findIndex((a) => a.type === "order")], true);
      verify(venue, calls[actions.findIndex((a) => a.type === "cancel")], false);
    } else {
      assert.equal(http.calls.length, 4);
      verify(venue, http.calls[1], true);
      verify(venue, http.calls[2], false);
    }
  });
test("Hyperliquid auto-approval amount on an unapproved main wallet", async (t) => {
  const http = await setup(t);
  fake("hyperliquid");
  http.reply((r) => hyper(r, 0));
  await execute([request("hyperliquid")], live);
  assert.ok(http.calls.some((r) => JSON.parse(r.body).action?.maxFeeRate === "0.1%"));
});
test("dry run, confirmation and credentials gate all private calls", async (t) => {
  const http = await setup(t);
  delete process.env.BINANCE_API_KEY;
  const intent = request("binance", "1.1119");
  http.reply(() => fixtures.binance[2]);
  const [plan] = await execute([intent]);
  assert.equal(plan.status, "dry-run");
  assert.equal(plan.notional, "99.99");
  assert.equal(plan.checks.order, true);
  await assert.rejects(execute([intent], { live: true }), /confirmation/);
  await assert.rejects(execute([intent], live), /credentials/);
  await assert.rejects(cancelOwned("foreign", live), /owned/);
  assert.equal(http.calls.length, 1);
  assert.match(http.calls[0].url, /exchangeInfo/);
  assert.throws(() =>
    planOrder({ ...intent, bars: intent.bars.slice(0, 1) }, { tick: "0.1", lot: "0.1" }),
  );
  assert.equal(planOrder(intent, { tick: "7", lot: "0.1" }).price, "91");
  fake("binance");
  await assert.rejects(execute([request("binance", "1.112")], live), /blocked/);
  assert.equal(http.calls.length, 2);
});
test("partial fill keeps slot, concurrent reservation and credential-bound cancellation", async (t) => {
  const http = await setup(t);
  fake("binance");
  const intent = request("binance");
  http.reply((r) => (r.url.includes("exchangeInfo") ? fixtures.binance[2] : responses.binance[0]));
  const pair = await Promise.allSettled([execute([intent], live), execute([intent], live)]);
  assert.equal(pair.filter((x) => x.status === "fulfilled").length, 1);
  const success = pair.find((x) => x.status === "fulfilled");
  assert.ok(success);
  const [{ id }] = success.value;
  await execute([request("binance", "0.1", "4"), request("binance", "0.1", "5")], live);
  await assert.rejects(execute([request("binance", "0.1", "6")], live), /blocked/);
  fake("binance");
  await assert.rejects(cancelOwned(id, live), /mismatch/);
  assert.equal(http.calls.filter((r) => r.method === "POST").length, 3);
  assert.equal(http.calls.filter((r) => r.method === "DELETE").length, 0);
});
test("rolling hour and UTC day caps include filled orders", async (t) => {
  const http = await setup(t);
  fake("binance");
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1, 1, 20) });
  http.reply((r) =>
    r.url.includes("exchangeInfo") ? fixtures.binance[2] : { orderId, status: "FILLED" },
  );
  const send = (id: string) => execute([request("binance", "1", id)], live);
  await send("a");
  await send("b");
  await assert.rejects(send("c"), /blocked/);
  t.mock.timers.tick(3600001);
  await send("c");
  await send("d");
  t.mock.timers.tick(3600001);
  await send("e");
  await assert.rejects(send("f"), /blocked/);
  t.mock.timers.tick(7200000);
  await send("f");
});
test("lost acknowledgements stop both legs from being retried", async (t) => {
  const http = await setup(t);
  fake("binance");
  const pair = [request("binance"), request("binance", "0.1", "4")];
  let placed = 0;
  http.reply((r) =>
    r.method === "GET" ? fixtures.binance[2] : placed++ === 0 ? responses.binance[0] : undefined,
  );
  const rows = await execute(pair, live);
  assert.deepEqual(
    rows.map((x) => x.status),
    ["open", "unknown"],
  );
  await assert.rejects(execute(pair, live), /blocked/);
  await assert.rejects(cancelOwned(rows[1].id, live), /owned/);
  assert.equal(placed, 2);
  const result = await cancelOwned(rows[0].id, live);
  assert.equal(result.status, "cancel_pending");
  assert.equal((await cancelOwned(rows[0].id, live)).action, "check");
  assert.equal(http.calls.filter((r) => r.method === "DELETE").length, 1);
});
test("first leg transport failure leaves second unsent", async (t) => {
  const http = await setup(t);
  fake("binance");
  http.reply((r) => (r.method === "GET" ? fixtures.binance[2] : undefined));
  const rows = await execute([request("binance"), request("binance", "0.1", "4")], live);
  assert.deepEqual(
    rows.map((x) => x.status),
    ["unknown", "unsent"],
  );
  assert.equal(http.calls.filter((r) => r.method === "POST").length, 1);
});
test("an edited exchange ID cannot redirect an owned cancellation", async (t) => {
  const http = await setup(t);
  fake("binance");
  http.reply((r) => (r.method === "GET" ? fixtures.binance[2] : responses.binance[0]));
  const [row] = await execute([request("binance")], live);
  const db = new DatabaseSync(
    join(String(process.env.HOME), ".multi-exchange-renko", "orders.sqlite"),
  );
  db.prepare("UPDATE orders SET exchange_id='999' WHERE id=?").run(row.id);
  db.close();
  await assert.rejects(cancelOwned(row.id, live), /mismatch/);
  assert.equal(http.calls.length, 2);
});
