import { createHash } from "node:crypto";
import { sdk } from "./clients.js";
import { UserError } from "./errors.js";
import type { Plan } from "./orders.js";
import type { Venue } from "./venues.js";

export function credentials(venue: Venue) {
  function required(field: string) {
    const value = process.env[`${venue.toUpperCase()}_${field}`];
    if (!value?.trim()) throw new UserError("Missing environment credentials");
    return value;
  }
  const auth =
    venue === "hyperliquid"
      ? { apiKey: "", apiSecret: required("PRIVATE_KEY") }
      : {
          apiKey: required("API_KEY"),
          apiSecret: required("API_SECRET"),
          apiPass: ["okx", "bitget", "kucoin"].includes(venue)
            ? required("API_PASSPHRASE")
            : undefined,
        };
  const account = venue === "htx" ? required("ACCOUNT_ID") : "";
  const owner = createHash("sha256")
    .update(JSON.stringify([venue, auth, account]))
    .digest("hex");
  return { owner, auth, account };
}
type Identity = ReturnType<typeof credentials>;
function accepted(value: unknown, filled = false) {
  if (typeof value !== "string" && !Number.isSafeInteger(value))
    throw new UserError("Missing order ID");
  const orderId = String(value);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(orderId) || orderId === "0")
    throw new UserError("Invalid order ID");
  return { orderId, status: filled ? "filled" : "open" } as const;
}
export async function submit(
  { venue, symbol, side, price, quantity }: Plan,
  { auth, account }: Identity,
) {
  const buy = side === "buy";
  switch (venue) {
    case "binance": {
      const r = await sdk.binance(auth).submitNewOrder({
        symbol,
        side: buy ? "BUY" : "SELL",
        type: "LIMIT",
        price,
        quantity,
        timeInForce: "GTC",
        newOrderRespType: "RESULT",
      });
      return accepted(r.orderId, r.status === "FILLED");
    }
    case "bybit": {
      const r = await sdk.bybit(auth).submitOrder({
        category: "spot",
        symbol,
        side: buy ? "Buy" : "Sell",
        orderType: "Limit",
        qty: quantity,
        price,
        timeInForce: "GTC",
      });
      if (r.retCode === 0) return accepted(r.result.orderId);
      break;
    }
    case "bitget": {
      const r = await sdk
        .bitget(auth)
        .spotSubmitOrder({ symbol, side, orderType: "limit", force: "gtc", price, size: quantity });
      if (r.code === "00000") return accepted(r.data.orderId);
      break;
    }
    case "coinbase": {
      const r = await sdk.coinbase(auth).submitOrder({
        product_id: symbol,
        side: buy ? "BUY" : "SELL",
        order_configuration: {
          limit_limit_gtc: { base_size: quantity, limit_price: price, post_only: false },
        },
      });
      if (r.success) return accepted(r.success_response?.order_id);
      break;
    }
    case "gateio": {
      const r = await sdk.gateio(auth).submitSpotOrder({
        currency_pair: symbol,
        side,
        type: "limit",
        amount: quantity,
        price,
        account: "spot",
        time_in_force: "gtc",
      });
      return accepted(r.id, r.status === "closed");
    }
    case "htx": {
      const r = await sdk.htx(auth).submitOrder({
        "account-id": account,
        symbol,
        type: buy ? "buy-limit" : "sell-limit",
        amount: quantity,
        price,
      });
      if (r.status === "ok") return accepted(r.data);
      break;
    }
    case "kraken": {
      const r = await sdk
        .kraken(auth)
        .submitOrder({ pair: symbol, type: side, ordertype: "limit", volume: quantity, price });
      if (!r.error.length) return accepted(r.result.txid[0]);
      break;
    }
    case "kucoin": {
      const r = await sdk
        .kucoin(auth)
        .submitHFOrder({ symbol, side, type: "limit", size: quantity, price });
      if (r.code === "200000") return accepted(r.data.orderId);
      break;
    }
    case "okx": {
      const [r] = await sdk.okx(auth).submitOrder({
        instId: symbol,
        tdMode: "cash",
        side,
        ordType: "limit",
        sz: quantity,
        px: price,
      });
      if (r.sCode === "0") return accepted(r.ordId);
      break;
    }
    case "hyperliquid": {
      const r = await sdk
        .hyperliquid(auth)
        .submitLimitOrder({ symbol, side, size: quantity, price, timeInForce: "Gtc" });
      if (r.status === "ok") {
        const status = r.response.data.statuses[0];
        if ("resting" in status) return accepted(status.resting.oid);
        if ("filled" in status) return accepted(status.filled.oid, true);
      }
      break;
    }
  }
  throw new UserError("Placement unconfirmed");
}

// A cancel acknowledgement alone may still be pending at the matching engine.
// Repeated invocations only query status after the first cancellation attempt.
export async function cancelAndCheck(
  venue: Venue,
  symbol: string,
  orderId: string,
  { auth }: Identity,
  send: boolean,
) {
  switch (venue) {
    case "binance": {
      const c = sdk.binance(auth);
      if (send) await c.cancelOrder({ symbol, orderId });
      const r = await c.getOrder({ symbol, orderId });
      return String(r.orderId) === orderId && ["FILLED", "CANCELED", "EXPIRED"].includes(r.status);
    }
    case "bitget": {
      const c = sdk.bitget(auth);
      if (send) await c.spotCancelOrder({ symbol, orderId });
      const r = (await c.getSpotOrder({ orderId })).data.find((x) => x.orderId === orderId);
      return !!r && ["filled", "cancelled", "canceled"].includes(r.status);
    }
    case "bybit": {
      const c = sdk.bybit(auth);
      if (send) await c.cancelOrder({ category: "spot", symbol, orderId });
      const r = (await c.getHistoricOrders({ category: "spot", symbol, orderId })).result.list.find(
        (x) => x.orderId === orderId,
      );
      return (
        !!r &&
        ["Filled", "Cancelled", "PartiallyFilledCanceled", "Rejected"].includes(r.orderStatus)
      );
    }
    case "coinbase": {
      const c = sdk.coinbase(auth);
      if (send) await c.cancelOrders({ order_ids: [orderId] });
      const r = (await c.getOrder({ order_id: orderId })).order;
      return (
        r.order_id === orderId &&
        ["FILLED", "CANCELLED", "CANCELED", "FAILED", "EXPIRED"].includes(r.status)
      );
    }
    case "htx": {
      const c = sdk.htx(auth);
      if (send) await c.cancelOrderById({ orderId });
      const r = (await c.getOrder({ orderId })).data;
      return (
        String(r.id) === orderId && ["filled", "canceled", "partial-canceled"].includes(r.state)
      );
    }
    case "gateio": {
      const c = sdk.gateio(auth),
        params = { currency_pair: symbol, order_id: orderId };
      if (send) await c.cancelSpotOrder(params);
      const r = await c.getSpotOrder(params);
      return r.id === orderId && (r.status === "closed" || r.status === "cancelled");
    }
    case "kucoin": {
      const c = sdk.kucoin(auth);
      if (send) await c.cancelHFOrder({ symbol, orderId });
      const r = (await c.getHFOrderDetailsByOrderId({ symbol, orderId })).data;
      return r.id === orderId && r.active === false;
    }
    case "kraken": {
      const c = sdk.kraken(auth);
      if (send) await c.cancelOrder({ txid: orderId });
      const r = (await c.getOrders({ txid: orderId })).result[orderId];
      return !!r && ["closed", "canceled", "expired"].includes(r.status);
    }
    case "okx": {
      const c = sdk.okx(auth),
        params = { instId: symbol, ordId: orderId };
      if (send) await c.cancelOrder(params);
      const [r] = await c.getOrderDetails(params);
      return r.ordId === orderId && ["filled", "canceled"].includes(r.state);
    }
    case "hyperliquid": {
      const c = sdk.hyperliquid(auth);
      if (send) await c.cancelOrders({ cancels: [{ a: symbol, o: Number(orderId) }] });
      const r = await c.getOrderStatus({ oid: orderId });
      return (
        r.status === "order" &&
        String(r.order.order.oid) === orderId &&
        ["filled", "canceled"].includes(r.order.status)
      );
    }
  }
}
