// Read-only RPC soak for the crank (ADR 0012 G). Mimics what `node ops/crank.mjs --once` reads in one
// pass (per pool: the pool account, four round accounts and a slot; plus the ops balance) and repeats
// it on the crank's tick, through the same failover as the crank, then reports the answers per endpoint.
// It holds no key and sends no transaction, so it is safe to run anywhere.
//
//   RPC_URLS="https://api.devnet.solana.com,https://devnet.helius-rpc.com/?api-key=..." \
//     node scripts/rpc-soak.mjs [--passes 60] [--every 10] [--pools 4]
//
// 60 passes at 10 s is ten minutes. Pass if no endpoint set reports a final 429 and the first endpoint
// (the public one) keeps most of the traffic. Do not point the relayer at anything this finds.

import { readFileSync } from "node:fs";
import { failoverFetch } from "../ops/rpc-failover.mjs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const passes = arg("passes", 60);
const every = arg("every", 10) * 1000;
const nPools = arg("pools", 4); // the main pool plus three mode pools
const urls = (process.env.RPC_URLS ?? "https://api.devnet.solana.com").split(",").map((u) => u.trim()).filter(Boolean);

const d = JSON.parse(readFileSync(new URL("../deployments/devnet.json", import.meta.url), "utf8"));
const pools = [d.cryptoPool.address, ...(d.modePools ?? []).map((p) => p.address)];
while (pools.length < nPools) pools.push(d.cryptoPool.address); // stand-ins until mode pools exist

const hits = new Map(urls.map((u) => [new URL(u).host, { ok: 0, limited: 0, failed: 0 }]));
const real = globalThis.fetch;
const counted = async (url, init) => {
  const h = hits.get(new URL(url).host);
  try {
    const res = await real(url, init);
    if (res.status === 429 || res.status === 403) h.limited++;
    else if (res.ok) h.ok++;
    else h.failed++;
    return res;
  } catch (e) {
    h.failed++;
    throw e;
  }
};
const f = failoverFetch(urls, { fetch: counted, log: (m) => console.log("  ", m) });
let finalFailures = 0;

async function rpc(method, params) {
  try {
    const res = await f(urls[0], {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    finalFailures++;
    console.log(`  final failure on ${method}: ${e.message}`);
  }
}

console.log(`soak: ${passes} passes every ${every / 1000}s, ${nPools} pools, endpoints: ${[...hits.keys()].join(", ")}`);
for (let pass = 1; pass <= passes; pass++) {
  await rpc("getBalance", [d.ops]);
  for (const pool of pools.slice(0, nPools)) {
    await rpc("getAccountInfo", [pool, { encoding: "base64" }]);
    for (let i = 0; i < 4; i++) await rpc("getAccountInfo", [pool, { encoding: "base64" }]);
    await rpc("getSlot", []);
  }
  if (pass % 6 === 0 || pass === passes) {
    console.log(`pass ${pass}/${passes}`, Object.fromEntries([...hits].map(([h, c]) => [h, `${c.ok} ok, ${c.limited} limited, ${c.failed} failed`])));
  }
  if (pass < passes) await new Promise((r) => setTimeout(r, every));
}
console.log(finalFailures ? `FAIL: ${finalFailures} calls failed on every endpoint` : "PASS: every call was answered by some endpoint");
process.exit(finalFailures ? 1 : 0);
