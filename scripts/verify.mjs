import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const name = "multi-exchange-renko-cli";
const root = mkdtempSync(join(tmpdir(), "renko-package-"));
function run(program, args, cwd = root) {
  return execFileSync(program, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: join(root, "cache") },
    maxBuffer: 10_000_000,
  });
}
const forbidden = [
  /\/(?:workspace|home|Users|tmp|root|mnt|var\/folders)(?:\/|\b)|\/private\/|[A-Z]:[\\/](?:Users|Documents)|file:\/\/|git@/i,
  /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|sk-|AKIA|ASIA|xox[baprs]-)[\w-]{15,}/,
  /(?:api[_-]?(?:key|secret|passphrase)|private[_-]?key|password|token|_authToken|secret)["']?\s*[:=]\s*["'`][^"'`\s]{5,}["'`]/i,
  /\b(?:Bearer\s+[\w.-]{16,}|0x[\da-f]{64}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/i,
  /https?:\/\/[^/\s]+:[^/\s]+@/,
];
try {
  const [pack] = JSON.parse(
    run("npm", ["pack", "--json", "--pack-destination", root], process.cwd()),
  );
  const archive = join(root, pack.filename);
  const files = run("tar", ["-tzf", archive]).trim().split("\n");
  assert.equal(files.length, pack.files.length);
  for (const path of files) {
    assert.match(
      path,
      /^package\/(?:dist\/[\w.-]+\.js|dist\/[\w.-]+\.d\.ts|LICENSE|README\.md|package\.json)$/,
    );
    const content = run("tar", ["-xOzf", archive, path]);
    if (forbidden.some((pattern) => pattern.test(`${path}\n${content}`)))
      throw Error(`Potential credential or private path in ${path}`);
  }
  console.log(`Scanned ${files.length} packed files`);
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }));
  run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", archive]);
  const help = run(join(root, "node_modules", ".bin", name), ["--help"]);
  for (const action of ["bars", "signals", "plan-order", "execute", "cancel-owned"])
    assert.ok(help.includes(action));
  const consumer = `import { buildBars, signals, venues, fetchMarkets, execute, cancelOwned, planOrder } from "${name}";
const { bars } = buildBars([{time: 1, id: "a", price: 10}, {time: 2, id: "b", price: 12}], { kind: "fixed", size: 1 });
if (bars.length !== 2 || signals(bars).length !== 0 || venues.length !== 10) throw Error();
for(const f of [execute, cancelOwned, planOrder, fetchMarkets]) if(typeof f !== "function") throw Error();`;
  writeFileSync(join(root, "consumer.mts"), consumer);
  run(process.execPath, ["consumer.mts"]);
  run(resolve("node_modules/.bin/tsc"), [
    "--strict",
    "--noEmit",
    "--target",
    "es2023",
    "--module",
    "nodenext",
    "consumer.mts",
  ]);
  console.log("Isolated install, CLI help, ESM and strict TypeScript passed");
} finally {
  rmSync(root, { recursive: true, force: true });
}
