// CPU cost of GET /api/v1/game/state, measured in Node's V8 (the engine workerd uses; Workers
// freeze timers between I/O, so it can't be timed in the Workers pool). Run in packages/shared:
//   npx vitest bench --run
// Results and what they mean for the 10 ms limit: docs/research/hono-workers-lifecycle.md.
import { address, getBase64Encoder } from "@solana/kit";
import { bench, describe } from "vitest";
import fx from "../../../workers/platform/test/fixtures/devnet-accounts.json";
import { decodePool, decodeRound, decodeTicket } from "./accounts";
import { roundPda } from "./pdas";

const PROGRAM = address(fx.programId);
const POOL = address(fx.pool.address);
const b64 = (s: string) => new Uint8Array(getBase64Encoder().encode(s));
const poolBytes = b64(fx.pool.data);
const roundBytes = b64(fx.rounds[0]?.data ?? "");
const ticketBytes = b64(fx.ticket.data);
let next = 1_000_000;

describe("GET /state building blocks", () => {
  bench("1 round PDA (cold isolate pays this ~11 times, then it is memoized)", async () => {
    await roundPda(PROGRAM, POOL, next++);
  });
  bench("decode pool + 11 rounds (every 3 s cache refresh)", () => {
    decodePool(poolBytes);
    for (let i = 0; i < 11; i++) decodeRound(roundBytes);
  });
  bench("decode 1 ticket (every refresh, per open ticket)", () => {
    decodeTicket(ticketBytes);
  });
});
