import { Decimal } from "decimal.js";
import { normalize, type Point } from "./bars.js";
import { sdk } from "./clients.js";
import { UserError } from "./errors.js";
import { type Venue, venues } from "./venues.js";

export type Source = "candles" | "trades";
export function symbolFor(venue: Venue, input: string) {
  const match = /^([A-Z0-9]{1,14}?)(?:[-/_]?(?:USD[TC]?))?$/.exec(input.toUpperCase());
  if (!match || !venues.includes(venue)) throw new UserError("Expected base asset or dollar pair");
  const base = match[1] === "XBT" ? "BTC" : match[1];
  switch (venue) {
    case "hyperliquid":
      return base;
    case "coinbase":
      return `${base}-USD`;
    case "kraken":
      return `${base === "BTC" ? "XBT" : base}USD`;
    case "kucoin":
    case "okx":
      return `${base}-USDT`;
    case "gateio":
      return `${base}_USDT`;
    case "htx":
      return `${base.toLowerCase()}usdt`;
    default:
      return `${base}USDT`;
  }
}
function trade(id: unknown, time: number, price: unknown): Point {
  if (id == null) throw new UserError("Missing trade ID");
  return { id: String(id), time: Math.trunc(time), price: Number(price) };
}
function candle(start: number, price: unknown, high: unknown, low: unknown): Point {
  return { ...trade(start, start + 60000, price), high: Number(high), low: Number(low) };
}
function standard(row: readonly unknown[]) {
  return candle(Number(row[0]), row[4], row[2], row[3]);
}
async function request(venue: Venue, symbol: string, source: Source, now: number) {
  const trades = source === "trades",
    limit = 100,
    startTime = now - limit * 60000;
  switch (venue) {
    case "binance": {
      const c = sdk.binance();
      return trades
        ? (await c.getRecentTrades({ symbol, limit })).map((t) => trade(t.id, t.time, t.price))
        : (await c.getKlines({ symbol, interval: "1m", limit })).map(standard);
    }
    case "bybit": {
      const c = sdk.bybit();
      return trades
        ? (
            await c.getPublicTradingHistory({ category: "spot", symbol, limit: 60 })
          ).result.list.map((t) => trade(t.execId, +t.time, t.price))
        : (await c.getKline({ category: "spot", symbol, interval: "1", limit })).result.list.map(
            standard,
          );
    }
    case "bitget": {
      const c = sdk.bitget();
      return trades
        ? (await c.getSpotRecentTrades({ symbol, limit: "100" })).data.map((t) =>
            trade(t.tradeId, +t.ts, t.price),
          )
        : (await c.getSpotCandles({ symbol, granularity: "1min", limit: "100" })).data.map(
            standard,
          );
    }
    case "okx": {
      const c = sdk.okx();
      return trades
        ? (await c.getTrades({ instId: symbol })).map((t) => trade(t.tradeId, +t.ts, t.px))
        : (await c.getCandles({ instId: symbol, bar: "1m" }))
            .filter((r) => String(r[8]) === "1")
            .map(standard);
    }
    case "gateio": {
      const c = sdk.gateio();
      return trades
        ? (await c.getSpotTrades({ currency_pair: symbol, limit })).map((t) =>
            trade(t.id, +t.create_time_ms, t.price),
          )
        : (await c.getSpotCandles({ currency_pair: symbol, interval: "1m", limit }))
            .filter((r) => String(r[7]) !== "false")
            .map((r) => candle(+r[0] * 1000, r[2], r[3], r[4]));
    }
    case "kucoin": {
      const c = sdk.kucoin();
      return trades
        ? (await c.getTradeHistories({ symbol })).data.map((t) =>
            trade(t.sequence, t.time / 1e6, t.price),
          )
        : (
            await c.getKlines({ symbol, type: "1min", startAt: Math.floor(startTime / 1000) })
          ).data.map((r) => candle(+r[0] * 1000, r[2], r[3], r[4]));
    }
    case "htx": {
      const c = sdk.htx();
      return trades
        ? (await c.getHistoryTrades({ symbol, size: limit })).data.flatMap((g) =>
            g.data.map((t) => trade(t["trade-id"] ?? t.id, t.ts, t.price)),
          )
        : (await c.getKlines({ symbol, period: "1min", size: limit })).data.map((t) =>
            candle(t.id * 1000, t.close, t.high, t.low),
          );
    }
    case "coinbase": {
      const c = sdk.coinbase();
      return trades
        ? (await c.getPublicMarketTrades({ product_id: symbol, limit })).trades.map((t) =>
            trade(t.trade_id, Date.parse(t.time), t.price),
          )
        : (
            await c.getPublicProductCandles({
              product_id: symbol,
              start: String(Math.floor(startTime / 1000)),
              end: String(Math.floor(now / 1000)),
              granularity: "ONE_MINUTE",
            })
          ).candles.map((t) => candle(+t.start * 1000, t.close, t.high, t.low));
    }
    case "kraken": {
      const c = sdk.kraken();
      if (trades) {
        const data = (await c.getRecentTrades({ pair: symbol, count: limit })).result;
        return Object.values(data).flatMap((rows) =>
          typeof rows === "string" ? [] : rows.map((r) => trade(r[6], r[2] * 1000, r[0])),
        );
      }
      const data = (await c.getCandles({ pair: symbol, interval: 1 })).result;
      return Object.values(data).flatMap((rows) =>
        typeof rows === "number"
          ? []
          : rows.slice(0, -1).map((r) => candle(r[0] * 1000, r[4], r[2], r[3])),
      );
    }
    case "hyperliquid": {
      const c = sdk.hyperliquid();
      return trades
        ? (await c.getRecentTrades({ coin: symbol })).map((t) => trade(t.tid, t.time, t.px))
        : (await c.getCandles({ coin: symbol, startTime, interval: "1m", endTime: now })).map((t) =>
            candle(t.t, t.c, t.h, t.l),
          );
    }
  }
}

export async function fetchMarket(venue: Venue, input: string, source: Source) {
  const symbol = symbolFor(venue, input),
    now = Date.now();
  try {
    const points = normalize(
      (await request(venue, symbol, source, now)).filter((t) => t.time <= now),
    ).slice(-100);
    if (!points.length) throw Error();
    return { venue, symbol, source, points };
  } catch {
    throw Error(`No usable ${source} for ${venue}`);
  }
}
export function fetchMarkets(input: string, source: Source, selected: readonly Venue[] = venues) {
  return Promise.all(
    selected.map(async (venue) => {
      try {
        return await fetchMarket(venue, input, source);
      } catch {
        return { venue, error: "Market data unavailable" };
      }
    }),
  );
}

export interface Rules {
  tick: string;
  lot: string;
}
function precision(places: unknown) {
  const n = Number(places);
  if (!Number.isInteger(n) || n < 0 || n > 18) throw new UserError("Missing market precision");
  return new Decimal(10).pow(-n).toFixed();
}
export async function fetchRules(venue: Venue, input: string, price: number): Promise<Rules> {
  const symbol = symbolFor(venue, input);
  switch (venue) {
    case "binance": {
      const f = (await sdk.binance().getExchangeInfo({ symbol })).symbols[0].filters;
      const pf = f.find((x) => x.filterType === "PRICE_FILTER"),
        lf = f.find((x) => x.filterType === "LOT_SIZE");
      if (!pf || !lf || !("tickSize" in pf) || !("stepSize" in lf))
        throw new UserError("Missing filters");
      return { tick: String(pf.tickSize), lot: String(lf.stepSize) };
    }
    case "bybit": {
      const f = (await sdk.bybit().getInstrumentsInfo({ category: "spot", symbol })).result.list[0];
      return { tick: f.priceFilter.tickSize, lot: f.lotSizeFilter.basePrecision };
    }
    case "bitget": {
      const f = (await sdk.bitget().getSpotSymbolInfo({ symbol })).data[0];
      return { tick: precision(f.pricePrecision), lot: precision(f.quantityPrecision) };
    }
    case "okx": {
      const f = (await sdk.okx().getInstruments({ instType: "SPOT", instId: symbol }))[0];
      return { tick: f.tickSz, lot: f.lotSz };
    }
    case "coinbase": {
      const f = await sdk.coinbase().getPublicProduct({ product_id: symbol });
      return { tick: f.price_increment || f.quote_increment, lot: f.base_increment };
    }
    case "gateio": {
      const f = await sdk.gateio().getSpotCurrencyPair({ currency_pair: symbol });
      return { tick: precision(f.precision), lot: precision(f.amount_precision) };
    }
    case "kucoin": {
      const f = (await sdk.kucoin().getSymbol({ symbol })).data;
      return { tick: f.priceIncrement, lot: f.baseIncrement };
    }
    case "htx": {
      const f = (await sdk.htx().getTradingSymbols()).data.find((x) => x.sc === symbol);
      return { tick: precision(f?.tpp), lot: precision(f?.tap) };
    }
    case "kraken": {
      const f = Object.values((await sdk.kraken().getAssetPairs({ pair: symbol })).result)[0];
      return { tick: f.tick_size ?? precision(f.pair_decimals), lot: precision(f.lot_decimals) };
    }
    case "hyperliquid": {
      const f = (await sdk.hyperliquid().getPerpMetadata()).universe.find((x) => x.name === symbol);
      if (!f) throw new UserError("Missing perp");
      return {
        tick: precision(Math.max(0, Math.min(6 - f.szDecimals, 4 - new Decimal(price).e))),
        lot: precision(f.szDecimals),
      };
    }
  }
}
