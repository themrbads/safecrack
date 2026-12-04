// Server and crank in one process, for hosting (Railway). One process keeps memory under the free plan's 0.5 GB.
//   RPC_URL=... SAFECRACK_OPS_KEY='[...]' PORT=8787 node start.mjs
import { mkdirSync } from "node:fs";

mkdirSync(new URL("./logs/", import.meta.url), { recursive: true });
await import("./server.mjs");
await import("./crank.mjs"); // loops forever
