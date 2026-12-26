export const venues = Object.freeze([
  "binance",
  "bitget",
  "bybit",
  "coinbase",
  "gateio",
  "htx",
  "hyperliquid",
  "kraken",
  "kucoin",
  "okx",
] as const);
export type Venue = (typeof venues)[number];
