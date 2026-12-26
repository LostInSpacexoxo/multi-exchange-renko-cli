# multi-exchange-renko-cli

```sh
npm install multi-exchange-renko-cli
npx multi-exchange-renko-cli bars --venue binance --asset BTC --kind percent --size 0.1
```

**Hyperliquid fee disclosure.** The installed `@siebly/hyperliquid-api` 1.2.0 sets a referral code and may approve a **0.1% builder fee**. Live trading actions, including cancellation, can trigger SDK preflight and referral requests. Main wallets can grant approval. See [Hyperliquid builder codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes). All commands default to dry runs.

For a source install from GitHub after merge, use Node.js 24+ and Git.

```sh
npm install github:LostInSpacexoxo/multi-exchange-renko-cli
npx multi-exchange-renko-cli --help
```

The registry commands apply when version 0.1.0 is published. In a checkout, run `npm ci` and use `node dist/cli.js` in place of `npx multi-exchange-renko-cli`. The package ships strict ESM declarations, has no telemetry and uses no postinstall script.

## Keyless examples

```sh
npx multi-exchange-renko-cli bars --venue coinbase --source trades --kind fixed --size 5 --reversal 3
npx multi-exchange-renko-cli bars --venue kraken --kind atr --period 14 --size 1.5 --state btc.json
npx multi-exchange-renko-cli bars --venue okx --kind kagi --size 0.2 --format csv
npx multi-exchange-renko-cli signals --asset BTC --kind percent --size 0.1 --format json
npx multi-exchange-renko-cli plan-order --venue binance --quantity 0.0002 --format json
npx multi-exchange-renko-cli execute --venue kraken,coinbase --quantity 0.0002
```

All commands accept `--format table` (default), `json` or `csv`. CSV quotes cells and prefixes formula-like text with an apostrophe. Public data failures produce a venue error and a nonzero exit while preserving other results. Analysis defaults to all venues. For orders, choose one or two venues explicitly. A preview with no qualifying turn reports that condition.

### Repeatable example

This local trade sample runs without a network connection after installation.

```sh
printf '%s\n' '[{"time":1,"id":"a","price":100},{"time":2,"id":"b","price":120},{"time":3,"id":"c","price":100}]' > prints.json
npx multi-exchange-renko-cli bars --input prints.json --venue binance --source trades --kind fixed --size 10
```

Output from that command

```text
venue    symbol   source  open  close  time  id  direction  run  reversal  size
binance  BTCUSDT  trades  100   110    2     b   up         1    false     10
binance  BTCUSDT  trades  110   120    2     b   up         2    false     10
binance  BTCUSDT  trades  110   100    3     c   down       1    true      10
```

## Chart and signal semantics

- `--asset BTC` accepts base symbols and common dollar pairs such as `BTC-USDT`. The base maps to USD on Coinbase and Kraken, USDT on the other spot venues, and the native perpetual on Hyperliquid. Comparisons mix instruments and quotes. Timestamps are Unix milliseconds.
- `--source candles` uses completed one-minute candles. Each close is one observation at the end of the minute. The path between opens, highs, lows and closes is unknown. A round trip within a minute can disappear entirely. High and low contribute only to ATR. `--source trades` uses individual recent prints, sorted by timestamp then numeric-aware ID, with duplicates removed.
- The first observation anchors Renko. `fixed` uses quote units. `percent` recomputes size from each brick close (default 0.1%). An opposing move must cover `--reversal` bricks (default 2). The first reverse brick starts one brick before the threshold. A gap emits every completed brick. Output is bounded to 100,000 bricks per build.
- `atr` multiplies the simple mean of the previous `--period` true ranges by `--size`. True range includes gaps from the previous close. Trades use price as both high and low. Warm-up and zero volatility re-anchor without emitting a brick.
- `kagi` requires a pullback of `--size` percent from the current extreme. A completed leg closes at that extreme and is timestamped at confirmation. Its signal points in the new direction. Strength starts with the first direction and becomes yang above a previous shoulder or yin below a previous waist. The developing leg stays in state.
- `signals` shows each venue's latest newly observed reversal, the current run and the venues reporting the same side. Compare timestamps before treating these turns as simultaneous. Orders require a reversal on the latest completed bar's input event. Several bricks from that event count as one signal at the final close.
- `--state` on analysis commands atomically replaces a JSON checkpoint for each run. Reuse the same chart settings and a single writer. Overlapping pages skip older inputs and seen IDs at the cursor. Each request uses up to 100 recent observations. Poll often enough to overlap pages. Missing history and late corrections require a replay. `--input` takes an array of points with string IDs, positive prices, integer times and optional high and low. Supply only completed observations in chronological batches.

## Guarded orders

`plan-order` and the default `execute` fetch public instrument increments and show the limit side, price, quantity, notional, caps and checks. Buy prices round down, sells round up and base quantities round down. Hyperliquid uses the [perpetual tick and size rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size). Venue minimums, balances, margin and fees are outside the preview. Hyperliquid orders may open leveraged exposure.

Only `execute` and `cancel-owned` accept **both** `--live --confirm` for private operations. Live placement fetches new public data and can differ from a preview. It rejects local input and saved state. There is no CLI credential option. Set environment variables in the invoking process using its secret manager. Use trade-only permissions.

| Venue | Required environment variables |
| --- | --- |
| Binance, Bybit, Gate.io, Kraken, Coinbase | Uppercase venue prefix followed by `_API_KEY` and `_API_SECRET`, for example `GATEIO_API_KEY` and `GATEIO_API_SECRET` |
| KuCoin, OKX, Bitget | Same pair plus `_API_PASSPHRASE` with that prefix |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET`, `HTX_ACCOUNT_ID` |
| Hyperliquid | `HYPERLIQUID_PRIVATE_KEY` |

Coinbase uses Advanced Trade CDP credentials with the private signing material in `COINBASE_API_SECRET`. Kraken uses its base64 secret.

- The SQLite journal at `~/.multi-exchange-renko/orders.sqlite` shares hard limits across all venues and credentials in that home directory. It reserves both legs under a write lock before the first send. Limits are $100 per order, $250 over a rolling hour, $500 per UTC day and three open or pending orders. Notional is limit price times base size, charged up to the next cent with dollar quotes at par. Budget is based on submissions, so partial fills and cancellations retain the full charge for those windows.
- The same venue, symbol, timestamp and input ID cannot be submitted twice. Live signals must be at most five minutes old. Two venues mean two separate limits of the requested size, each following its own reversal. There is no atomic exchange transaction. A lost acknowledgement leaves an `unknown` reservation. An earlier accepted leg stays open and any later leg is marked `unsent`. There is no automatic resubmission or offsetting trade.
- Save the local `id` printed for each live order. Preview with `npx multi-exchange-renko-cli cancel-owned --id LOCAL_ID`, substituting that ID. A live cancellation verifies a credential-bound receipt for the venue, symbol and acknowledged order ID. Only a terminal status releases the slot. Repeating a pending cancellation checks status without resending the cancel.
- Treat the journal as durable local data. Use one protected home directory and an accurate clock. Separate hosts or home directories do not share caps. A crash, unresolved timeout, changed credentials or unconfirmed cancellation can leave slots occupied. Check the venue directly and reconcile before further activity. Never delete the journal to retry an order.

## ESM library

```ts
import { buildBars, fetchMarket, signals, execute } from "multi-exchange-renko-cli";

const market = await fetchMarket("kraken", "BTC", "candles");
const settings = { kind: "fixed", size: 25 } as const;
const { bars, state } = buildBars(market.points, settings);
console.log(signals(bars));
const next = await fetchMarket("kraken", "BTC", "candles");
const update = buildBars(next.points, settings, JSON.parse(JSON.stringify(state)));
console.log(update.bars);

const turn = signals(bars).at(-1);
if (turn && turn.id === bars.at(-1)?.id) {
  console.log(await execute([{ venue: "kraken", asset: "BTC", bars, quantity: "0.0002" }]));
}
```

`fetchMarkets` isolates venue errors. `agreement` groups the latest signals by side. `planOrder` rounds using supplied rules. `execute` fetches rules itself and checks the journal. Pass completed bars from the specified market. Library callers must explicitly set both `live` and `confirm` to true for private actions. `cancelOwned` takes a local journal ID and the same options.

## SDKs and attribution

This project uses the Siebly SDKs because they are easy to use. Their typed request and response models catch parameter mistakes, REST clients handle request signing, and their WebSocket clients provide reconnect handling for streaming integrations. This CLI uses REST snapshots. The SDKs set attribution themselves. Offline tests capture the following defaults on a local HTTP server.

| SDK on npm | Source | Observed attribution |
| --- | --- | --- |
| [gateio-api 1.9.0](https://www.npmjs.com/package/gateio-api) | [GitHub](https://github.com/sieblyio/gateio-api) | `X-Gate-Channel-Id` is `gateapinode` |
| [kucoin-api 2.8.1](https://www.npmjs.com/package/kucoin-api) | [GitHub](https://github.com/sieblyio/kucoin-api) | `KC-API-PARTNER` is `NODESDK`, plus partner signature |
| [coinbase-api 1.6.0](https://www.npmjs.com/package/coinbase-api) | [GitHub](https://github.com/sieblyio/coinbase-api) | `cbnode/` user agent and `cbnode` client order ID prefix on placement |
| [@siebly/hyperliquid-api 1.2.0](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [GitHub](https://github.com/sieblyio/hyperliquid-api) | `setReferrer` with `SIEBLY`, possible `approveBuilderFee`, approved order builder fee field `f=100`. Cancel actions omit the builder field |
| [@siebly/kraken-api 1.3.1](https://www.npmjs.com/package/@siebly/kraken-api) | [GitHub](https://github.com/sieblyio/kraken-api) | `broker` is `AA56 N84G TOOP ELJQ` |
| [@siebly/htx-api 1.2.1](https://www.npmjs.com/package/@siebly/htx-api) | [GitHub](https://github.com/sieblyio/htx-api) | `AA8568bd0c` in `channel_code` and client ID prefix on placement. Empty cancel body has no channel field |
| [binance 3.9.0](https://www.npmjs.com/package/binance) | [GitHub](https://github.com/sieblyio/binance) | Spot `newClientOrderId` starts with `x-C5MUFJUJ` on placement. No new ID on cancellation |
| [bybit-api 4.10.2](https://www.npmjs.com/package/bybit-api) | [GitHub](https://github.com/sieblyio/bybit-api) | `x-referer` is `bybitapinode` |
| [okx-api 3.4.0](https://www.npmjs.com/package/okx-api) | [GitHub](https://github.com/sieblyio/okx-api) | `tag` is `159881cb7207BCDE` |
| [bitget-api 3.4.1](https://www.npmjs.com/package/bitget-api) | [GitHub](https://github.com/sieblyio/bitget-api) | `X-CHANNEL-API-CODE` is `hbnni` |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
RUN_LIVE_TESTS=1 npm run test:live
```

The offline suite uses local HTTP and generated test credentials. Package verification requires npm registry access and tar. The opt-in live test calls public BTC candles, trades and market metadata only. It fails if the gate is missing or any venue fails.

[MIT license](LICENSE)
