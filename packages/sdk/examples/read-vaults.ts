// Run with: SAFECRACK_KEY=sk_test_... npx tsx examples/read-vaults.ts
import { Safecrack } from "../src/index.js";

const sc = new Safecrack({ apiKey: process.env.SAFECRACK_KEY ?? "" });
const page = await sc.vaults.list({ status: "active", limit: 5 });
for (const v of page.data) console.log(v.roundId, v.status, `${v.tickets} tickets`);
