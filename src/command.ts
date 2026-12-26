import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  agreement,
  buildBars,
  type Point,
  type Settings,
  type Signal,
  type State,
  signals,
} from "./bars.js";
import { UserError } from "./errors.js";
import { fetchMarkets, symbolFor } from "./market.js";
import { cancelOwned, disclose, disclosure, execute, type OrderRequest } from "./orders.js";
import { type Row, render } from "./output.js";
import { type Venue, venues } from "./venues.js";

const help = `multi-exchange-renko-cli 0.1.0

Usage: multi-exchange-renko-cli <command> [options]
  bars            Completed Renko bricks or Kagi legs
  signals         Latest reversal and current run by venue
  plan-order      Preview one or two reversal limits
  execute         Preview or submit reversal limits
  cancel-owned    Preview or cancel by --id <local journal ID>

  --venue <name[,name]>  Default all for analysis, required for orders
  --asset <base>         BTC by default
  --source <source>      candles (1m close) or trades
  --kind <kind>          percent (default), fixed, atr or kagi
  --size <number>        Percent, quote units or ATR multiplier
  --period <n>           ATR lookback, default 14
  --reversal <n>         Renko reversal bricks, default 2
  --state <file>         Resume and save analysis state
  --input <file>         Local JSON points for one venue, dry runs only
  --quantity <decimal>   Base size per order
  --format <format>      table, json or csv
  --live --confirm       Required together for private actions

Venues: ${venues.join(", ")}
Dry-run by default. ${disclosure}`;

const string = { type: "string" } as const;
const flag = { type: "boolean" } as const;
const options = {
  help: { ...flag, short: "h" },
  version: flag,
  asset: string,
  venue: string,
  source: string,
  kind: string,
  size: string,
  period: string,
  reversal: string,
  state: string,
  input: string,
  quantity: string,
  id: string,
  format: string,
  live: flag,
  confirm: flag,
};
function parse(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch {
    throw new UserError("Invalid option. See --help.");
  }
}
type Flags = ReturnType<typeof parse>["values"];
function settings(flags: Flags): Settings {
  const kind = flags.kind ?? "percent",
    size = Number(flags.size ?? (kind === "percent" ? 0.1 : 1)),
    reversal = Number(flags.reversal ?? 2);
  if ((flags.period && kind !== "atr") || (flags.reversal && kind === "kagi"))
    throw new UserError("Incompatible chart options");
  if (kind === "kagi") return { kind, size };
  if (kind === "atr") return { kind, size, reversal, period: Number(flags.period ?? 14) };
  if (kind === "fixed" || kind === "percent") return { kind, size, reversal };
  throw new UserError("Unknown chart kind");
}
interface Saved {
  version: 1;
  charts: Record<string, State>;
}
function read(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new UserError("Cannot read JSON file");
  }
}
function load(path?: string): Saved {
  if (!path || !existsSync(path)) return { version: 1, charts: {} };
  const saved = read(path);
  if (
    saved?.version !== 1 ||
    !saved.charts ||
    typeof saved.charts !== "object" ||
    Array.isArray(saved.charts)
  )
    throw new UserError("Invalid state file");
  return saved;
}

export async function command(args: string[]) {
  if (args.includes("--live")) disclose();
  const { values: f, positionals } = parse(args);
  const [action] = positionals;
  if (f.version) return { output: "0.1.0", code: 0 };
  if (f.help || !args.length) return { output: help, code: 0 };
  const format = f.format ?? "table";
  const order = action === "execute" || action === "plan-order";
  if (positionals.length !== 1 || !["table", "json", "csv"].includes(format))
    throw new UserError("Invalid arguments");
  if (f.live && ((action !== "execute" && action !== "cancel-owned") || !f.confirm || f.input))
    throw new UserError("Live mode requires execute or cancel-owned, --confirm and public input");
  if (action === "cancel-owned") {
    if (!f.id) throw new UserError("Missing journal ID");
    const row = await cancelOwned(f.id, f);
    return { output: render([row], format), code: row.status === "cancel_pending" ? 1 : 0 };
  }
  if (!order && action !== "bars" && action !== "signals") throw new UserError("Unknown command");
  const selected = f.venue ? (f.venue.split(",") as Venue[]) : venues;
  if (selected.some((v) => !venues.includes(v)) || new Set(selected).size !== selected.length)
    throw new UserError("Invalid venues");
  if (order && (!f.quantity || selected.length > 2 || f.state))
    throw new UserError("Orders require --quantity, one or two venues and no state file");
  const source = f.source ?? "candles",
    asset = f.asset ?? "BTC";
  if (source !== "candles" && source !== "trades") throw new UserError("Invalid source");
  const config = settings(f);
  buildBars([], config);
  const saved = load(f.state);
  if (f.input && selected.length !== 1) throw new UserError("Choose one venue for local input");
  const markets = f.input
    ? [
        {
          venue: selected[0],
          source,
          symbol: symbolFor(selected[0], asset),
          points: read(f.input) as Point[],
        },
      ]
    : await fetchMarkets(asset, source, selected);
  const rows: Row[] = [],
    requests: OrderRequest[] = [];
  const latest: Record<string, Signal | undefined> = {};
  let code = 0;
  for (const market of markets) {
    const { venue } = market;
    if ("error" in market) {
      rows.push(market);
      code = 1;
      continue;
    }
    const { symbol, points } = market;
    const key = JSON.stringify([venue, symbol, source, f.input ?? null]);
    const context = { venue, symbol, source };
    try {
      const { bars, state } = buildBars(points, config, saved.charts[key]);
      saved.charts[key] = state;
      if (action === "bars") {
        for (const bar of bars) rows.push({ ...context, ...bar });
      } else if (action === "signals") {
        const signal = signals(bars).at(-1);
        latest[venue] = signal;
        rows.push({
          ...context,
          ...signal,
          side: signal?.side ?? "none",
          direction: state.direction,
          run: config.kind === "kagi" ? bars.at(-1)?.run : state.run,
        });
      } else {
        const last = bars.at(-1),
          s = signals(bars).at(-1);
        if (!last || !s || s.id !== last.id || s.time !== last.time) {
          rows.push({ ...context, status: "no confirmed reversal on latest bar" });
          continue;
        }
        requests.push({ venue, asset, bars, quantity: f.quantity ?? "" });
      }
    } catch {
      rows.push({ ...context, error: "Invalid prices, chart settings or saved state" });
      code = 1;
    }
  }
  if (action === "signals") {
    const groups = agreement(latest);
    for (const row of rows)
      if (row.side === "buy" || row.side === "sell") row.agreement = groups[row.side];
  }
  if (order && requests.length === selected.length) {
    const results = await execute(requests, f);
    rows.push(...results.map((r) => ({ ...r, source })));
    if (results.some((r) => r.status === "unknown" || r.status === "unsent")) code = 1;
  } else if (order && f.live) code = 1;
  if (f.state) {
    const temp = `${f.state}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(saved), { mode: 0o600, flag: "wx", flush: true });
    renameSync(temp, f.state);
  }
  return { output: render(rows, format), code };
}
