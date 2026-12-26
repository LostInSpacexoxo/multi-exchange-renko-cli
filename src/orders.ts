import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Decimal } from "decimal.js";
import { type Bar, signals } from "./bars.js";
import { UserError } from "./errors.js";
import { fetchRules, type Rules, symbolFor } from "./market.js";
import { cancelAndCheck, credentials, submit } from "./private.js";
import { type Venue, venues } from "./venues.js";

export const limits = Object.freeze({ order: 100, hour: 250, day: 500, open: 3 });
export const disclosure =
  "Hyperliquid SDK 1.2.0 sets a referral code and may approve a 0.1% builder fee.";
export interface OrderRequest {
  venue: Venue;
  asset: string;
  bars: Bar[];
  quantity: string;
}
export interface Options {
  live?: boolean;
  confirm?: boolean;
}
const D = Decimal.clone({ precision: 64 });
function amount(x: string) {
  if (!/^\d{1,18}(\.\d{1,18})?$/.test(x) || !new D(x).gt(0))
    throw new UserError("Invalid positive decimal");
  return new D(x);
}

export function planOrder({ venue, asset, bars, quantity }: OrderRequest, { tick, lot }: Rules) {
  const last = bars.at(-1),
    s = signals(bars).at(-1);
  if (
    !last ||
    !s ||
    s.time !== last.time ||
    s.id !== last.id ||
    !Number.isSafeInteger(last.time) ||
    last.time < 0 ||
    !last.id
  )
    throw new UserError("Latest completed bar did not confirm a reversal");
  const increment = amount(tick),
    step = amount(lot);
  const price = amount(new D(last.close).toFixed())
    .div(increment)
    .toDP(0, s.side === "buy" ? D.ROUND_DOWN : D.ROUND_UP)
    .mul(increment);
  const qty = amount(quantity).div(step).floor().mul(step);
  if (price.lte(0) || qty.lte(0)) throw new UserError("Order below venue increment");
  const symbol = symbolFor(venue, asset);
  return {
    venue,
    symbol,
    side: s.side,
    type: "limit" as const,
    price: price.toFixed(),
    quantity: qty.toFixed(),
    notional: price.mul(qty).toFixed(),
    tick,
    lot,
    time: last.time,
    print: last.id,
  };
}
export type Plan = ReturnType<typeof planOrder>;

function journal(live: boolean) {
  const dir = join(homedir(), ".multi-exchange-renko");
  const path = join(dir, "orders.sqlite");
  if (live) mkdirSync(dir, { mode: 0o700, recursive: true });
  const db = new DatabaseSync(live || existsSync(path) ? path : ":memory:");
  db.exec(`PRAGMA busy_timeout=5000;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS orders (
 id TEXT PRIMARY KEY, event TEXT UNIQUE NOT NULL, owner TEXT NOT NULL,
 venue TEXT NOT NULL, symbol TEXT NOT NULL, plan TEXT NOT NULL,
 created INTEGER NOT NULL, cents INTEGER NOT NULL, status TEXT NOT NULL, exchange_id TEXT
 ) STRICT;`);
  return db;
}
function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
let disclosed = false;
export function disclose() {
  if (!disclosed) console.error(disclosure);
  disclosed = true;
}
function checkOptions(options: Options) {
  if (options.live === true) {
    disclose();
    if (options.confirm !== true) throw new UserError("Live execution requires confirmation");
    return true;
  }
  return false;
}

function reserve(db: DatabaseSync, plans: Plan[], owners: string[], live: boolean) {
  return transaction(db, () => {
    const now = Date.now(),
      hour = now - 3600000,
      day = now - (now % 86400000);
    const usage = db
      .prepare(`SELECT
 COALESCE(SUM(CASE WHEN created>? THEN cents ELSE 0 END),0) AS hourly,
 COALESCE(SUM(CASE WHEN created>=? THEN cents ELSE 0 END),0) AS daily,
 COUNT(*) FILTER(WHERE status NOT IN ('closed','filled')) AS pending
 FROM orders WHERE status!='unsent'`)
      .get(hour, day);
    if (!usage) throw new UserError("Missing journal");
    const events = plans.map((p) => JSON.stringify([p.venue, p.symbol, p.time, p.print]));
    const costs = plans.map((p) => new D(p.notional).mul(100).ceil().toNumber());
    const total = costs.reduce((a, b) => a + b, 0);
    const checks = {
      order: costs.every((c) => c <= limits.order * 100),
      hour: Number(usage.hourly) + total <= limits.hour * 100,
      day: Number(usage.daily) + total <= limits.day * 100,
      open: Number(usage.pending) + plans.length <= limits.open,
      unique:
        new Set(events).size === plans.length &&
        !events.some((e) => db.prepare("SELECT id FROM orders WHERE event=?").get(e)),
      fresh: plans.every((p) => p.time <= now && now - p.time <= 300000),
    };
    const ids = events.map(() => (live ? randomUUID() : ""));
    if (live) {
      if (!Object.values(checks).every(Boolean))
        throw new UserError("Reservation blocked by safety checks");
      const insert = db.prepare("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,NULL)");
      for (const [i, p] of plans.entries()) {
        insert.run(
          ids[i],
          events[i],
          owners[i],
          p.venue,
          p.symbol,
          JSON.stringify(p),
          now,
          costs[i],
          "reserved",
        );
      }
    }
    return { checks, ids };
  });
}

// Bind acknowledged IDs to the original credential, venue and symbol. The
// local journal receipt is separate from all exchange signing handled by SDKs.
function receipt(
  identity: ReturnType<typeof credentials>,
  id: string,
  symbol: string,
  orderId: string,
) {
  return createHmac("sha256", identity.auth.apiSecret)
    .update(JSON.stringify(["renko-order", identity.owner, id, symbol, orderId]))
    .digest("hex");
}

export async function execute(input: OrderRequest[], options: Options = {}) {
  const requests = structuredClone(input);
  const live = checkOptions(options);
  if (requests.length < 1 || requests.length > 2) throw new UserError("Expected one or two orders");
  const identities = live ? requests.map((r) => credentials(r.venue)) : [];
  const plans = await Promise.all(
    requests.map(async (request) => {
      const last = request.bars.at(-1);
      if (!last) throw new UserError("No completed bar");
      const rules = await fetchRules(request.venue, request.asset, last.close);
      return planOrder(request, rules);
    }),
  );
  const db = journal(live);
  try {
    const { checks, ids } = reserve(
      db,
      plans,
      identities.map((x) => x.owner),
      live,
    );
    const rows = plans.map((p, i) => ({
      ...p,
      checks,
      limits,
      id: ids[i],
      status: live ? "reserved" : "dry-run",
    }));
    if (!live) return rows;
    const update = db.prepare("UPDATE orders SET status=?, exchange_id=?, owner=? WHERE id=?");
    let stopped = false;
    for (const [i, p] of plans.entries()) {
      const row = rows[i];
      if (stopped) {
        row.status = "unsent";
        update.run(row.status, null, identities[i].owner, row.id);
        continue;
      }
      try {
        const r = await submit(p, identities[i]);
        row.status = r.status;
        update.run(
          row.status,
          r.orderId,
          receipt(identities[i], row.id, p.symbol, r.orderId),
          row.id,
        );
      } catch {
        stopped = true;
        row.status = "unknown";
        update.run(row.status, null, identities[i].owner, row.id);
      }
    }
    return rows;
  } finally {
    db.close();
  }
}

export async function cancelOwned(id: string, options: Options = {}) {
  const live = checkOptions(options);
  const db = journal(live);
  try {
    const record = transaction(db, () => {
      const row = db
        .prepare("SELECT * FROM orders WHERE id=? AND status IN ('open','cancel_pending')")
        .get(id);
      if (!row?.exchange_id || !venues.includes(row.venue as Venue))
        throw new UserError("No cancellable owned order");
      const venue = row.venue as Venue;
      const identity = live ? credentials(venue) : undefined;
      if (identity) {
        if (receipt(identity, id, String(row.symbol), String(row.exchange_id)) !== row.owner)
          throw new UserError("Credential mismatch");
        db.prepare("UPDATE orders SET status='cancel_pending' WHERE id=?").run(id);
      }
      return {
        id,
        venue,
        symbol: String(row.symbol),
        orderId: String(row.exchange_id),
        send: row.status === "open",
        identity,
      };
    });
    const { venue, symbol, orderId, send, identity } = record;
    let status = "dry-run";
    if (identity) {
      status = "cancel_pending";
      try {
        if (await cancelAndCheck(venue, symbol, orderId, identity, send)) {
          db.prepare("UPDATE orders SET status='closed' WHERE id=?").run(id);
          status = "closed";
        }
      } catch {
        /* The cancel may have reached the venue. Keep the slot reserved. */
      }
    }
    return { id, venue, symbol, orderId, action: send ? "cancel" : "check", status };
  } finally {
    db.close();
  }
}
