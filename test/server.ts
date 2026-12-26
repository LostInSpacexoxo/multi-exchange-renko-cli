import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import axios from "axios";

export interface Request {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
  method: string;
}
export async function server() {
  const calls: Request[] = [];
  let respond: (request: Request) => unknown = () => ({});
  const app = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = { url: req.url ?? "", method: req.method ?? "", headers: req.headers, body };
    calls.push(request);
    const data = respond(request);
    if (data === undefined) {
      res.destroy();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const address = app.address();
  if (!address || typeof address === "string") throw Error();
  const base = `http://127.0.0.1:${address.port}`;
  // Both builds of Axios receive the final signed config. Only change the origin.
  const engines: (typeof axios)[] = [axios, createRequire(import.meta.url)("axios")];
  const adapters = engines.map((a) => a.defaults.adapter);
  for (const engine of engines) {
    engine.defaults.adapter = (config) => {
      const url = new URL(config.url ?? "", config.baseURL);
      return engine.getAdapter("http")({
        ...config,
        url: base + url.pathname + url.search,
        baseURL: base,
        proxy: false,
        maxRedirects: 0,
      });
    };
  }
  return {
    calls,
    reply(fn: typeof respond) {
      respond = fn;
    },
    close() {
      engines.forEach((a, i) => {
        a.defaults.adapter = adapters[i];
      });
      app.close();
    },
  };
}
export const meta = { universe: [{ name: "BTC", szDecimals: 3 }] };
export const info: Record<string, unknown> = {
  meta,
  allPerpMetas: [meta],
  spotMeta: { tokens: [], universe: [] },
  perpDexs: [null],
  userRole: { role: "user" },
  maxBuilderFee: 100,
};
