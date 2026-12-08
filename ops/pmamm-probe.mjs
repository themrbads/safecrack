// One-off probe for the call markets keeper: measures what one market costs in SOL.
//   PMAMM_COLLATERAL=<mint> node ops/pmamm-probe.mjs <marketId> <secs> <liquidity>
// Prints the SOL the keeper spent and the market's address. Not part of the running keeper.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { keyPath } from "./lib.mjs";
import { createCallMarket, makeClient } from "./pmamm-keeper.mjs";

const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const kp = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath("safecrack-pmamm-keeper.json"), "utf8"))));
const client = makeClient(kp);
const [id, secs = "400"] = process.argv.slice(2);
const before = await client.connection.getBalance(kp.publicKey);
const out = await createCallMarket(client, {
  marketId: BigInt(id),
  endTs: Math.floor(Date.now() / 1000) + Number(secs),
  name: `Safecrack probe ${id}`,
});
const after = await client.connection.getBalance(kp.publicKey);
console.log(JSON.stringify({ ...out, solSpent: (before - after) / 1e9 }));
