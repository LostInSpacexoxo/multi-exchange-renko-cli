import { SpotClient as Htx } from "@siebly/htx-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { MainClient } from "binance";
import { RestClientV2 } from "bitget-api";
import { RestClientV5 } from "bybit-api";
import { CBAdvancedTradeClient } from "coinbase-api";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { RestClient as Okx } from "okx-api";

const network = { timeout: 10000, maxRedirects: 0 };
interface Auth {
  apiKey: string;
  apiSecret: string;
  apiPass?: string;
}
export const sdk = {
  binance: (a?: Auth) =>
    new MainClient(
      { api_key: a?.apiKey, api_secret: a?.apiSecret, disableTimeSync: true },
      network,
    ),
  bitget: (a?: Auth) => new RestClientV2(a, network),
  bybit: (a?: Auth) => new RestClientV5({ key: a?.apiKey, secret: a?.apiSecret }, network),
  coinbase: (a?: Auth) => new CBAdvancedTradeClient(a, network),
  gateio: (a?: Auth) => new Gate(a, network),
  htx: (a?: Auth) => new Htx(a, network),
  hyperliquid: (a?: Auth) => new Hyperliquid({ privateKey: a?.apiSecret }, network),
  kraken: (a?: Auth) => new Kraken(a, network),
  kucoin: (a?: Auth) => new Kucoin({ ...a, apiPassphrase: a?.apiPass }, network),
  okx: (a?: Auth) => new Okx(a, network),
};
export type Venue = keyof typeof sdk;
export const venues = Object.freeze(Object.keys(sdk) as Venue[]);
