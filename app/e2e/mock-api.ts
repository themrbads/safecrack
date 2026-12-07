// A fake round server for e2e tests: the same routes and bodies as ops/server.mjs and the
// Worker's /api/v1/game, answered in the browser by Playwright so no chain or network is used.
// One MockApi per page; its state changes as the test buys tickets and claims the faucet.

import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import type { Page, Route } from "@playwright/test";

export const PROGRAM_ID = "67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n";
const POOL = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const RELAYER = Keypair.generate();
const STAKE = 5_000_000;
const ENTER = [139, 49, 209, 114, 88, 91, 77, 134];
const roundKey = (id: number) => new PublicKey(new Uint8Array(32).fill(id & 255));

// Two other players with tickets in the open vault, so Tail and the crowd have something to show.
export const POSTER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const OTHER = "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";

const LEGS = [
  { kind: 0, a: 0, b: 0, bps: 0, label: "SOL ends higher" },
  { kind: 0, a: 1, b: 0, bps: 0, label: "BTC ends higher" },
  { kind: 1, a: 0, b: 1, bps: 0, label: "SOL beats BTC" },
  { kind: 2, a: 0, b: 0, bps: 17, label: "SOL moves more than 0.17%" },
  { kind: 2, a: 1, b: 0, bps: 13, label: "BTC moves more than 0.13%" },
];

export interface MockOptions {
  /** Seconds until the next vault locks. */
  lockIn?: number;
  /** Start the player with play-USDC (skips the first-visit faucet). */
  funded?: boolean;
  /** Every /state call fails, as if the server were down. */
  down?: boolean;
  /** The faucet refuses a call without a Turnstile token, as the Worker does in production. */
  requireToken?: boolean;
  /** /relay answers with this error instead of landing the ticket. */
  relayError?: string;
}

type Ticket = { address: string; round: string; roundId: number; owner: string; picks: number; poster: string | null };

const round = (id: number, lock: number, extra: Record<string, unknown> = {}) => ({
  id,
  lock,
  end: lock + 900,
  state: 0,
  tickets: 0,
  stakes: 0,
  pickCounts: Array(32).fill(0) as number[],
  start: [null, null],
  endPrices: [null, null],
  result: null as number | null,
  pot: 0,
  winners: 0,
  share: 0,
  paidScore: 0,
  ...extra,
});

export class MockApi {
  t0 = Math.floor(Date.now() / 1000);
  balances = new Map<string, number>();
  tickets: Ticket[] = [];
  calls: string[] = [];
  /** The turnstileToken of each faucet call (undefined when none was sent). */
  faucetTokens: (string | undefined)[] = [];
  taking: ReturnType<typeof round>[];
  options: MockOptions;

  constructor(options: MockOptions = {}) {
    this.options = options;
    const lock = this.t0 + (options.lockIn ?? 400);
    this.taking = [round(42, lock), round(43, lock + 900)];
    this.addTicket(POSTER, 0b10101, null);
    this.addTicket(OTHER, 0b10101, POSTER);
    this.addTicket(OTHER, 0b00011, null);
  }

  addTicket(owner: string, picks: number, poster: string | null, roundId = 42) {
    const r = this.taking.find((x) => x.id === roundId);
    if (!r) throw new Error(`round ${roundId} not open`);
    r.tickets += 1;
    r.stakes += STAKE;
    r.pickCounts[picks] = (r.pickCounts[picks] ?? 0) + 1;
    const address = Keypair.generate().publicKey.toBase58();
    this.tickets.push({ address, round: `round-${roundId}`, roundId, owner, picks, poster });
    return address;
  }

  state(owner: string | null) {
    const now = Math.floor(Date.now() / 1000);
    const running = round(41, this.t0 - 200, {
      tickets: 4,
      stakes: 4 * STAKE,
      start: [
        { price: 182.41, publishTs: this.t0 - 199 },
        { price: 97_310.5, publishTs: this.t0 - 199 },
      ],
      liveMask: 0b01001,
    });
    const recent = [
      round(40, this.t0 - 1100, { state: 1, tickets: 6, result: 0b11010, pot: 30 * STAKE, winners: 0, paidScore: 4 }),
      round(39, this.t0 - 2000, { state: 1, tickets: 3, result: 0b00111, pot: 3 * STAKE, winners: 1, share: 3 * STAKE, paidScore: 5 }),
    ];
    const s = {
      now,
      programId: PROGRAM_ID,
      pool: {
        address: POOL,
        stake: STAKE,
        posterCutBps: 1000,
        roundSecs: 900,
        carry: 30 * STAKE,
        roundsWithoutWin: 2,
        valveRounds: 6,
        priceWindowSecs: 120,
        roundsPlayed: 41,
        legs: LEGS,
      },
      feeds: { SOL: "H6ARHf6YXhGYeQfUzQNGk6rDNnLBQKrenN712K4AQJEG", BTC: "GVXRSBjFk6e6J3NbVPXohDJetcTjaeeuykUpbQF8UoMU" },
      prices: { SOL: { price: 182.73, publishTs: now - 2 }, BTC: { price: 97_244.1, publishTs: now - 2 } },
      taking: this.taking.filter((r) => now < r.lock),
      running,
      recent,
      tickets: this.tickets,
    };
    if (!owner) return s;
    const usdc = this.balances.get(owner);
    return {
      ...s,
      me: {
        usdc: usdc ?? (this.options.funded ? 50_000_000 : 0),
        hasTokenAccount: usdc != null || !!this.options.funded,
        openTickets: this.tickets.filter((t) => t.owner === owner),
      },
    };
  }

  prepare({ owner, roundId, picks, poster }: { owner: string; roundId: number; picks: number; poster?: string }) {
    // Same account order and data as the real `enter` (idl/safecrack.json); the round account
    // is a stand-in key that encodes the round id, so relay() can tell which vault it was for.
    const ix = new TransactionInstruction({
      programId: new PublicKey(PROGRAM_ID),
      keys: [
        { pubkey: new PublicKey(POOL), isSigner: false, isWritable: false },
        { pubkey: roundKey(roundId), isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: new PublicKey(owner), isSigner: true, isWritable: false },
        { pubkey: RELAYER.publicKey, isSigner: true, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
      ],
      data: Buffer.from([...ENTER, picks, ...(poster ? new PublicKey(poster).toBytes() : new Uint8Array(32))]),
    });
    const tx = new Transaction().add(ix);
    tx.feePayer = RELAYER.publicKey;
    tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  }

  relay(b64: string) {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    const ix = tx.instructions[0];
    if (!ix) throw new Error("no instruction");
    const owner = ix.keys[3]?.pubkey.toBase58() ?? "";
    const signed = tx.signatures.find((s) => s.publicKey.toBase58() === owner)?.signature;
    if (!signed) throw new Error("missing ticket owner signature");
    const picks = ix.data[8] ?? 0;
    const roundId = ix.keys[1]?.pubkey.toBytes()[0] ?? 42;
    const poster = ix.data.subarray(9, 41).some((b) => b !== 0) ? new PublicKey(ix.data.subarray(9, 41)).toBase58() : null;
    this.balances.set(owner, (this.balances.get(owner) ?? 50_000_000) - STAKE);
    this.addTicket(owner, picks, poster, roundId);
    return Keypair.generate().publicKey.toBase58() + Keypair.generate().publicKey.toBase58().slice(0, 44);
  }

  /** Route every API call from `page` to this mock. Both the old root paths and /api/v1/game work. */
  async attach(page: Page) {
    await page.route(/(\/api\/v1\/game|:8787)\/(state|config|prepare|faucet|relay|feedback)(\?|$)/, (route) => this.handle(route));
  }

  async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const name = url.pathname.split("/").pop() ?? "";
    this.calls.push(name);
    const body = req.postDataJSON?.() ?? {};
    const ok = (json: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", json, headers: { "access-control-allow-origin": "*" } });
    const bad = (status: number, message: string) =>
      route.fulfill({
        status,
        contentType: "application/json",
        json: { error: { code: "bad_request", message } },
        headers: { "access-control-allow-origin": "*" },
      });
    try {
      if (name === "state") return this.options.down ? bad(503, "down") : ok(this.state(url.searchParams.get("owner")));
      if (name === "faucet") {
        this.faucetTokens.push(body.turnstileToken);
        if (this.options.requireToken && !body.turnstileToken) return bad(403, "Complete the human check first");
        this.balances.set(body.owner, 50_000_000);
        return ok({ signature: "faucet-sig", amount: 50_000_000 });
      }
      if (name === "prepare") return ok({ tx: this.prepare(body) });
      if (name === "relay") return this.options.relayError ? bad(400, this.options.relayError) : ok({ signature: this.relay(body.tx) });
      if (name === "feedback") return ok({ ok: true });
      return ok({ programId: PROGRAM_ID });
    } catch (e) {
      return bad(400, (e as Error).message);
    }
  }
}
