import { venues } from "../src/clients.js";
import { fetchMarket, fetchRules } from "../src/market.js";

if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Set RUN_LIVE_TESTS=1 to request public market data.");
  process.exit(1);
}
await Promise.all(
  venues.map(async (venue) => {
    const checks = await Promise.allSettled([
      fetchMarket(venue, "BTC", "candles"),
      fetchMarket(venue, "BTC", "trades"),
      fetchRules(venue, "BTC", 100000),
    ]);
    const failures = ["candles", "trades", "increments"].filter(
      (_, i) => checks[i].status === "rejected",
    );
    console.log(venue, failures.length ? "FAIL" : "PASS", failures.join(", "));
    if (failures.length) process.exitCode = 1;
  }),
);
