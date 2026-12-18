// Follow events with no server of your own. Run with: SAFECRACK_KEY=sk_test_... npx tsx examples/poll-events.ts
import { Safecrack } from "../src/index.js";

const sc = new Safecrack({ apiKey: process.env.SAFECRACK_KEY ?? "" });
const ctl = new AbortController();
process.on("SIGINT", () => ctl.abort());
for await (const e of sc.events.poll({ signal: ctl.signal, intervalMs: 20_000 })) {
  console.log(e.occurredAt, e.type, e.id);
}
