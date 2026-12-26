import { Decimal } from "decimal.js";
import { UserError } from "./errors.js";

export type Settings =
  | { kind: "fixed" | "percent"; size: number; reversal?: number }
  | { kind: "atr"; size: number; period: number; reversal?: number }
  | { kind: "kagi"; size: number };

export interface Point {
  time: number;
  id: string;
  price: number;
  high?: number;
  low?: number;
}
export type Direction = "up" | "down";
export interface State {
  config: string;
  cursor?: { time: number; ids: string[] };
  anchor?: number;
  previous?: number;
  ranges: number[];
  direction?: Direction;
  run: number;
  extreme?: number;
  shoulder?: number;
  waist?: number;
  strength?: "yang" | "yin";
}
export interface Bar {
  open: number;
  close: number;
  time: number;
  id: string;
  direction: Direction;
  run: number;
  reversal: boolean;
  size: number;
  strength?: "yang" | "yin";
}
export function normalize(points: Point[]) {
  const seen = new Set<string>();
  return [...points]
    .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id, "en", { numeric: true }))
    .filter((p) => {
      if (
        !Number.isSafeInteger(p.time) ||
        p.time < 0 ||
        !p.id ||
        !Number.isFinite(p.price) ||
        p.price <= 0
      )
        throw new UserError("Invalid price or timestamp");
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
}

function kagi(state: State, p: Point, percent: number, bars: Bar[]) {
  const open = state.anchor ?? p.price;
  const last = state.extreme ?? open;
  if (!state.direction && p.price === open) return;
  const direction = state.direction ?? (p.price > open ? "up" : "down");
  const up = direction === "up";
  const extreme = up ? Math.max(last, p.price) : Math.min(last, p.price);
  if (!state.direction) {
    if (up) state.waist = open;
    else state.shoulder = open;
  }
  state.strength ??= up ? "yang" : "yin";
  if (up && extreme > (state.shoulder ?? Infinity)) state.strength = "yang";
  if (!up && extreme < (state.waist ?? 0)) state.strength = "yin";
  state.direction = direction;
  state.extreme = extreme;
  const threshold = new Decimal(extreme).mul(percent).div(100);
  if (new Decimal(extreme).minus(p.price).abs().lt(threshold)) return;
  // Only the leg ending at the extreme is final. Its timestamp is the confirming print.
  bars.push({
    open,
    close: extreme,
    direction,
    time: p.time,
    id: p.id,
    run: 1,
    reversal: true,
    size: threshold.toNumber(),
    strength: state.strength,
  });
  if (up) state.shoulder = extreme;
  else state.waist = extreme;
  state.anchor = extreme;
  state.extreme = p.price;
  state.direction = up ? "down" : "up";
  if (up && p.price < (state.waist ?? open)) state.strength = "yin";
  if (!up && p.price > (state.shoulder ?? open)) state.strength = "yang";
}

export function buildBars(points: Point[], settings: Settings, prior?: State) {
  const { kind, size } = settings;
  const reversal = settings.kind === "kagi" ? 1 : (settings.reversal ?? 2);
  const period = settings.kind === "atr" ? settings.period : 0;
  if (
    !["kagi", "atr", "fixed", "percent"].includes(kind) ||
    !Number.isFinite(size) ||
    size <= 0 ||
    ((kind === "kagi" || kind === "percent") && size >= 100) ||
    !Number.isSafeInteger(reversal) ||
    reversal < 1 ||
    (kind === "atr" && (!Number.isSafeInteger(period) || period < 1 || period > 10000))
  )
    throw new UserError("Invalid chart settings");
  const config = JSON.stringify([kind, size, reversal, period]);
  const state: State = prior ? structuredClone(prior) : { config, ranges: [], run: 0 };
  if (state.config !== config) throw new UserError("State configuration mismatch");
  const bars: Bar[] = [];
  for (const p of normalize(points)) {
    if (
      state.cursor &&
      (p.time < state.cursor.time ||
        (p.time === state.cursor.time && state.cursor.ids.includes(p.id)))
    )
      continue;
    if (p.time !== state.cursor?.time) state.cursor = { time: p.time, ids: [] };
    state.cursor.ids.push(p.id);
    state.anchor ??= p.price;
    if (kind === "kagi") {
      kagi(state, p, size, bars);
      continue;
    }
    let unit = new Decimal(size);
    if (kind === "atr") {
      const high = p.high ?? p.price,
        low = p.low ?? p.price,
        prev = state.previous ?? p.price;
      if (!(high >= p.price && low <= p.price && low > 0 && Number.isFinite(high)))
        throw new UserError("Invalid candle range");
      const ready = state.ranges.length === period;
      if (ready)
        unit = Decimal.sum(...state.ranges)
          .div(period)
          .mul(size);
      state.ranges.push(new Decimal(Math.max(high, prev)).minus(Math.min(low, prev)).toNumber());
      if (ready) state.ranges.shift();
      state.previous = p.price;
      if (!ready || unit.isZero()) {
        state.anchor = p.price;
        continue;
      }
    }
    while (true) {
      const anchor: number = state.anchor;
      const step = kind === "percent" ? unit.mul(anchor).div(100) : unit;
      const delta = new Decimal(p.price).minus(anchor);
      const direction = delta.gt(0) ? "up" : "down";
      const turn = !!state.direction && direction !== state.direction;
      const distance = turn ? reversal : 1;
      if (delta.abs().lt(step.mul(distance))) break;
      const change = direction === "up" ? step : step.neg();
      const close = change.mul(distance).plus(anchor).toNumber();
      if (close === anchor || bars.length >= 100000) throw new UserError("Increase brick size");
      state.run = turn ? 1 : state.run + 1;
      state.direction = direction;
      state.anchor = close;
      bars.push({
        open: change
          .mul(distance - 1)
          .plus(anchor)
          .toNumber(),
        close,
        time: p.time,
        id: p.id,
        direction,
        run: state.run,
        reversal: turn,
        size: step.toNumber(),
      });
    }
  }
  return { bars, state };
}

export interface Signal {
  time: number;
  id: string;
  price: number;
  side: "buy" | "sell";
  run: number;
}
export function signals(bars: Bar[]): Signal[] {
  const result: Signal[] = [];
  for (const bar of bars) {
    if (bar.reversal) {
      // A Kagi leg closes on confirmation of the opposite direction.
      const buy = bar.strength ? bar.direction === "down" : bar.direction === "up";
      result.push({
        time: bar.time,
        id: bar.id,
        price: bar.close,
        side: buy ? "buy" : "sell",
        run: bar.run,
      });
    } else {
      const current = result.at(-1);
      if (current && current.id === bar.id && current.time === bar.time) {
        current.run = bar.run;
        current.price = bar.close;
      }
    }
  }
  return result;
}
export function agreement(latest: Record<string, Signal | undefined>) {
  const result: { buy: string[]; sell: string[] } = { buy: [], sell: [] };
  for (const [venue, s] of Object.entries(latest)) if (s) result[s.side].push(venue);
  return result;
}
