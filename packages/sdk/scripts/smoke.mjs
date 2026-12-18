// A real call against a deployed API with a sandbox key. Run after `npm run build`:
//   SAFECRACK_KEY=sk_test_... [SAFECRACK_BASE_URL=https://...] node scripts/smoke.mjs
import { Safecrack } from "../dist/esm/index.js";

const apiKey = process.env.SAFECRACK_KEY ?? "";
if (!apiKey.startsWith("sk_test_")) throw new Error("set SAFECRACK_KEY to a sk_test_ key");
const sc = new Safecrack({ apiKey, baseUrl: process.env.SAFECRACK_BASE_URL });
const health = await sc.health();
console.log("health", health);
if (health.tier !== "sandbox") throw new Error(`expected the sandbox tier, got ${health.tier}`);
const vaults = await sc.vaults.list({ limit: 3 });
console.log("vaults", vaults.data.length, "next", vaults.next);
const events = await sc.events.list({ after: "0", limit: 5 });
console.log("events", events.data.length, "cursor", events.next);
console.log("ok");
