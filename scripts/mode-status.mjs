// Flip a vault-mode registry row (ADR 0012): draft -> live after its canary passed, live -> ended
// when it is over. Signs in with the ops key, which must be in the Worker's ADMIN_WALLETS.
//
//   node scripts/mode-status.mjs <pool address> <draft|live|ended> --api https://<worker host>
//
// The crank and the game API follow deployments/devnet.json, not this row: set the same status
// there too (and restart the crank, deploy the Worker). The API refuses a 4th live mode pool.

import { opsKeypair } from "../ops/lib.mjs";
import { adminSession } from "./create-mode-pool.mjs";

const [pool, status] = process.argv.slice(2);
const api = process.argv[process.argv.indexOf("--api") + 1];
if (!pool || !["draft", "live", "ended"].includes(status) || !process.argv.includes("--api") || !api?.startsWith("https://")) {
  console.error("usage: node scripts/mode-status.mjs <pool> <draft|live|ended> --api https://<worker host>");
  process.exit(2);
}
const post = await adminSession(api, opsKeypair());
const { r, j } = await post(`/api/v1/admin/modes/${pool}/status`, { status });
console.log(r.status, JSON.stringify(j));
process.exit(r.ok ? 0 : 1);
