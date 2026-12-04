// Port parity for ops/server.mjs: config, state, prepare -> sign -> relay, faucet, feedback,
// against a fake Solana RPC. Failure paths: tampered relay txs, RPC down, faucet limits.
import { env } from "cloudflare:test";
import { roundPda, ticketPda } from "@safecrack/shared";
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  type Instruction,
  type KeyPairSigner,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Transaction,
  verifySignature,
} from "@solana/kit";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import idl from "../../../idl/safecrack.json";
import { isAppRoute } from "../src/index";
import {
  CRYPTO_POOL,
  CRYPTO_VAULT,
  ENTER_ACCOUNTS,
  ENTER_DISCRIMINATOR,
  PROGRAM_ID,
  PYTH,
} from "../src/lib/game/deployment";
import { HOT_KEY_MIN_LAMPORTS, resetBudgetCache } from "../src/lib/game/budget";
import { FAUCET_AMOUNT, FAUCET_PER_IP_PER_HOUR } from "../src/lib/game/faucet";
import {
  liveRoundIds,
  ownerTokenAccount,
  recentRoundIds,
  resetReadsCache,
} from "../src/lib/game/reads";
import { enterInstruction, LIGHTHOUSE_PROGRAM } from "../src/lib/game/tickets";
import { resetLocalLimits } from "../src/lib/rate-limit";
import { getHotKey } from "../src/lib/solana/hot-key";
import { resetBlockhashCache } from "../src/lib/solana/rpc";
import {
  FEEDBACK_PER_IP_PER_HOUR,
  PREPARE_PER_IP_PER_MINUTE,
  RELAY_PER_IP_PER_MINUTE,
  RELAY_PER_MINUTE,
  STATE_OWNER_PER_IP_PER_MINUTE,
} from "../src/routes/game";
import fx from "./fixtures/devnet-accounts.json";
import {
  account,
  api,
  apiWithEnv,
  ctxSlot,
  errorOf,
  mockRpc,
  newWallet,
  randomAddress,
  randomSignature,
} from "./helpers";

const bytes = (s: string) => new Uint8Array(getBase64Encoder().encode(s));
const now = () => Math.floor(Date.now() / 1000);
const BLOCKHASH = { blockhash: randomAddress() as Blockhash, lastValidBlockHeight: 1000n };

let hot: KeyPairSigner;
beforeAll(async () => {
  hot = await getHotKey(env);
});
beforeEach(() => {
  resetReadsCache();
  resetBudgetCache();
  resetBlockhashCache();
  resetLocalLimits();
});
afterEach(() => vi.restoreAllMocks());

/** A Round account built from the real round 67 bytes with new id / times / start prices. */
function roundBytes(o: { id: number; lockTs: number; endTs: number; start?: [number, number] }) {
  const d = bytes(fx.rounds[0]?.data ?? "");
  const v = new DataView(d.buffer);
  v.setBigUint64(40, BigInt(o.id), true);
  v.setBigInt64(56, BigInt(o.lockTs), true);
  v.setBigInt64(64, BigInt(o.endTs), true);
  if (o.start) {
    o.start.forEach((price, i) => {
      const at = 73 + i * 20; // PricePoint: price i64, expo i32, publish_ts i64
      v.setBigInt64(at, BigInt(price * 100), true);
      v.setInt32(at + 8, -2, true);
      v.setBigInt64(at + 12, BigInt(o.lockTs), true);
    });
  }
  return d;
}

function pythBytes(price: number) {
  const d = new Uint8Array(134);
  const v = new DataView(d.buffer);
  v.setBigInt64(73, BigInt(price * 1e8), true);
  v.setInt32(89, -8, true);
  v.setBigInt64(93, BigInt(now()), true);
  return d;
}

function tokenAccountBytes(amount: number) {
  const d = new Uint8Array(165);
  new DataView(d.buffer).setBigUint64(64, BigInt(amount), true);
  return d;
}

function buildTx(ixs: Instruction[], feePayer: Address = hot.address): Transaction {
  const msg = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(BLOCKHASH, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  return compileTransaction(msg);
}

async function ticketIx(
  owner: Address,
  overrides: Partial<Parameters<typeof enterInstruction>[0]> = {},
) {
  const round = await roundPda(PROGRAM_ID, CRYPTO_POOL, 67);
  return enterInstruction({
    pool: CRYPTO_POOL,
    round,
    ticket: await ticketPda(PROGRAM_ID, round, owner, 22),
    owner,
    payer: hot.address,
    ownerToken: await ownerTokenAccount(owner),
    vault: CRYPTO_VAULT,
    picks: 22,
    poster: address("11111111111111111111111111111111"),
    ...overrides,
  });
}

const wire = (tx: Transaction) => getBase64EncodedWireTransaction(tx);
const decode = (b: string) => getTransactionDecoder().decode(getBase64Encoder().encode(b));

/** RPC for prepare/relay/state; returns the sent transactions. */
function chainMock(extra: Record<string, (p: unknown[]) => unknown> = {}) {
  const sent: string[] = [];
  const calls = mockRpc({
    getLatestBlockhash: () => ({
      ...ctxSlot,
      value: { blockhash: BLOCKHASH.blockhash, lastValidBlockHeight: 1000 },
    }),
    sendTransaction: (p) => {
      sent.push(p[0] as string);
      return randomSignature();
    },
    getSignatureStatuses: () => ({
      ...ctxSlot,
      value: [
        {
          slot: 5,
          confirmations: 1,
          err: null,
          confirmationStatus: "confirmed",
          status: { Ok: null },
        },
      ],
    }),
    getAccountInfo: () => ({ ...ctxSlot, value: null }),
    getBalance: () => ({ ...ctxSlot, value: 1_000_000_000 }),
    ...extra,
  });
  return { sent, calls };
}

describe("program constants", () => {
  it("match the IDL", () => {
    const enter = idl.instructions.find((i) => i.name === "enter");
    expect([...ENTER_DISCRIMINATOR]).toEqual(enter?.discriminator);
    expect([...ENTER_ACCOUNTS]).toEqual(enter?.accounts.map((a) => a.name));
    expect(PROGRAM_ID).toBe(idl.address);
  });

  it("walk live and recent round ids like ops/state.mjs", () => {
    expect(liveRoundIds(67n, 64n)).toEqual([67, 66, 65]);
    expect(liveRoundIds(3n, 0xffff_ffff_ffff_ffffn)).toEqual([3, 2, 1, 0]);
    expect(liveRoundIds(0xffff_ffff_ffff_ffffn, 0xffff_ffff_ffff_ffffn)).toEqual([]);
    expect(recentRoundIds(64n)).toEqual([64, 63, 62, 61, 60, 59, 58, 57]);
    expect(recentRoundIds(2n)).toEqual([2, 1, 0]);
  });
});

describe("GET /api/v1/game/config and /state", () => {
  it("config names the hot key as relayer", async () => {
    const res = await api("/api/v1/game/config");
    const body = (await res.json()) as { relayer: string; programId: string };
    expect(body.relayer).toBe(hot.address);
    expect(body.programId).toBe(PROGRAM_ID);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("state reads pool, rounds, prices and tickets in the old shape", async () => {
    const t = now();
    const r65 = await roundPda(PROGRAM_ID, CRYPTO_POOL, 65);
    const r66 = await roundPda(PROGRAM_ID, CRYPTO_POOL, 66);
    const r67 = await roundPda(PROGRAM_ID, CRYPTO_POOL, 67);
    const r64 = await roundPda(PROGRAM_ID, CRYPTO_POOL, 64);
    const accounts: Record<string, Uint8Array> = {
      [CRYPTO_POOL]: bytes(fx.pool.data),
      [r67]: roundBytes({ id: 67, lockTs: t + 300, endTs: t + 1200 }),
      [r66]: roundBytes({ id: 66, lockTs: t - 100, endTs: t + 800, start: [200, 90_000] }),
      [r64]: bytes(fx.rounds[1]?.data ?? ""),
      [PYTH.SOL]: pythBytes(202),
      [PYTH.BTC]: pythBytes(89_000),
    };
    const owner = fx.ticket.decoded.owner;
    const calls = mockRpc({
      getAccountInfo: (p) => {
        const d = accounts[p[0] as string];
        return { ...ctxSlot, value: d ? account(d) : null };
      },
      getMultipleAccounts: (p) => ({
        ...ctxSlot,
        value: (p[0] as string[]).map((a) => (accounts[a] ? account(accounts[a]) : null)),
      }),
      getProgramAccounts: (p) => {
        const filters = (p[1] as { filters: { memcmp: { offset: number; bytes: string } }[] })
          .filters;
        const key = filters[1]?.memcmp.bytes;
        const match = key === r66 || key === owner;
        return match
          ? [{ pubkey: fx.ticket.address, account: account(bytes(fx.ticket.data)) }]
          : [];
      },
    });

    const res = await api(`/api/v1/game/state?owner=${owner}`, {
      headers: { "cf-connecting-ip": "10.2.0.1" },
    });
    expect(res.status).toBe(200);
    const s = (await res.json()) as Record<string, any>;
    expect(s.programId).toBe(PROGRAM_ID);
    expect(s.pool).toMatchObject({
      address: CRYPTO_POOL,
      stake: 5_000_000,
      carry: 70_000_000,
      roundsPlayed: 65,
    });
    expect(s.pool.legs[0].label).toBe("SOL ends higher");
    expect(s.taking.map((r: { id: number }) => r.id)).toEqual([67]);
    expect(s.running.id).toBe(66);
    // SOL up (200 -> 202), BTC down (90k -> 89k): leg 0 "SOL ends higher" is live-true.
    expect(s.running.liveMask & 1).toBe(1);
    expect(s.recent.map((r: { id: number }) => r.id)).toEqual([64]);
    expect(s.prices.SOL.price).toBeCloseTo(202);
    expect(s.tickets).toEqual([
      {
        address: fx.ticket.address,
        round: r66,
        owner,
        picks: fx.ticket.decoded.picks,
        poster: null,
        roundId: 66,
      },
    ]);
    expect(s.me).toEqual({
      usdc: 0,
      hasTokenAccount: false,
      openTickets: [expect.objectContaining({ owner })],
    });
    // One batched read for rounds + feeds.
    expect(calls.filter((c) => c.method === "getMultipleAccounts")).toHaveLength(1);
    expect(r65).toBeTruthy();

    // A second call within 3 s comes from the isolate cache (only `me` reads again).
    const before = calls.length;
    await api("/api/v1/game/state");
    expect(calls.length).toBe(before);
  });

  it(`limits ?owner= reads to ${STATE_OWNER_PER_IP_PER_MINUTE} a minute per network address`, async () => {
    chainMock({ getProgramAccounts: () => [] });
    const read = async () =>
      api(`/api/v1/game/state?owner=${(await newWallet()).address}`, {
        headers: { "cf-connecting-ip": "10.2.1.1" },
      });
    // The pool read fails (no account), which still counts: the limit runs before any RPC.
    for (let i = 0; i < STATE_OWNER_PER_IP_PER_MINUTE; i++) {
      expect((await read()).status).not.toBe(429);
    }
    expect((await read()).status).toBe(429);
  });

  it("answers 503 in the shared shape when the RPC is down", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const res = await api("/api/v1/game/state");
    expect(res.status).toBe(503);
    expect((await errorOf(res)).code).toBe("upstream_unavailable");
  });
});

const relay = (tx: Transaction, ip = "10.1.0.1") =>
  api("/api/v1/game/relay", { body: { tx: wire(tx) }, headers: { "cf-connecting-ip": ip } });

describe("POST /api/v1/game/prepare + /relay", () => {
  it("prepare -> owner signs -> relay co-signs and sends", async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    const prep = await api("/api/v1/game/prepare", {
      body: { owner: owner.address, roundId: 67, picks: 22 },
    });
    expect(prep.status).toBe(200);
    const { tx } = (await prep.json()) as { tx: string };
    const unsigned = decode(tx);
    const msg = getCompiledTransactionMessageDecoder().decode(unsigned.messageBytes);
    expect(msg.version).toBe("legacy");
    if (msg.version !== "legacy") return;
    expect(msg.staticAccounts[0]).toBe(hot.address);
    const programs = msg.instructions.map((ix) => msg.staticAccounts[ix.programAddressIndex]);
    expect(programs).toEqual([COMPUTE_BUDGET_PROGRAM_ADDRESS, PROGRAM_ID]);

    const signed = await partiallySignTransaction([owner.keyPair], unsigned);
    const res = await api("/api/v1/game/relay", { body: { tx: wire(signed) } });
    expect(res.status).toBe(200);
    const { signature } = (await res.json()) as { signature: string };
    expect(signature).toBeTruthy();

    expect(sent).toHaveLength(1);
    const out = decode(sent[0] as string);
    for (const [addr, sig] of Object.entries(out.signatures)) {
      expect(sig).not.toBeNull();
      const ok = await verifySignature(
        await getPublicKeyFromAddress(addr as Address),
        sig as never,
        out.messageBytes,
      );
      expect(ok).toBe(true);
    }
  });

  async function relayError(tx: Transaction, sign: KeyPairSigner[] = [], ip = "10.1.0.1") {
    chainMock();
    const signed = sign.length
      ? await partiallySignTransaction(
          sign.map((s) => s.keyPair),
          tx,
        )
      : tx;
    const res = await relay(signed, ip);
    expect(res.status).toBe(400);
    return (await errorOf(res)).message;
  }

  it("refuses a transaction that is not a ticket", async () => {
    const tx = buildTx([getSetComputeUnitPriceInstruction({ microLamports: 20_000n })]);
    expect(await relayError(tx)).toBe("exactly one ticket per transaction");
  });

  it("refuses a ticket with an extra instruction that spends the relayer", async () => {
    const owner = await newWallet();
    const drain: Instruction = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [
        { address: hot.address, role: AccountRole.WRITABLE_SIGNER },
        { address: owner.address, role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([2, 0, 0, 0, 0, 202, 154, 59, 0, 0, 0, 0]),
    };
    expect(await relayError(buildTx([await ticketIx(owner.address), drain]), [owner])).toBe(
      "only Safecrack instructions are relayed",
    );
  });

  it("refuses wrong fee payer, unknown pool, relayer as owner, two tickets, huge priority fee", async () => {
    const owner = await newWallet();
    expect(await relayError(buildTx([await ticketIx(owner.address)], owner.address), [owner])).toBe(
      "fee payer must be the relayer",
    );
    expect(
      await relayError(
        buildTx([await ticketIx(owner.address, { pool: address(randomAddress()) })]),
        [owner],
      ),
    ).toBe("unknown pool");
    expect(await relayError(buildTx([await ticketIx(owner.address, { owner: hot.address })]))).toBe(
      "relayer used outside payer",
    );
    const two = buildTx([
      await ticketIx(owner.address),
      await ticketIx(owner.address, { picks: 3 }),
    ]);
    expect(await relayError(two, [owner])).toBe("exactly one ticket per transaction");
    const pricey = buildTx([
      getSetComputeUnitPriceInstruction({ microLamports: 1_000_000_000n }),
      await ticketIx(owner.address),
    ]);
    expect(await relayError(pricey, [owner])).toBe("priority fee too high");
  });

  it("allows Lighthouse assertions only when they don't touch the relayer", async () => {
    const owner = await newWallet();
    let kind = 9; // AssertTokenAccount
    const assertion = (who: Address): Instruction => ({
      programAddress: LIGHTHOUSE_PROGRAM,
      accounts: [{ address: who, role: AccountRole.READONLY }],
      data: new Uint8Array([kind, 2, 3]),
    });
    expect(
      await relayError(buildTx([await ticketIx(owner.address), assertion(hot.address)]), [owner]),
    ).toBe("relayer used outside payer");
    kind = 0; // MemoryWrite creates accounts: not an assertion
    expect(
      await relayError(buildTx([await ticketIx(owner.address), assertion(owner.address)]), [owner]),
    ).toBe("only Lighthouse assertions are allowed");
    kind = 9;
    const { sent } = chainMock();
    const ok = await partiallySignTransaction(
      [owner.keyPair],
      buildTx([await ticketIx(owner.address), assertion(owner.address)]),
    );
    expect((await relay(ok, "10.1.1.1")).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("refuses a ticket the owner didn't sign, or one changed after signing", async () => {
    const owner = await newWallet();
    expect(await relayError(buildTx([await ticketIx(owner.address)]))).toBe(
      "missing ticket owner signature",
    );

    const signed = await partiallySignTransaction(
      [owner.keyPair],
      buildTx([await ticketIx(owner.address)]),
    );
    const tampered = new Uint8Array(signed.messageBytes);
    const picksAt = tampered.length - 33; // picks byte sits right before the 32-byte poster
    tampered[picksAt] = (tampered[picksAt] ?? 0) ^ 1;
    const forged = { ...signed, messageBytes: tampered as never };
    expect(await relayError(forged)).toBe("missing ticket owner signature");
  });

  it("refuses garbage", async () => {
    chainMock();
    const res = await api("/api/v1/game/relay", { body: { tx: "bm90IGEgdHg=" } });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe("not a legacy transaction");
  });

  it("refuses ticket data of the wrong length", async () => {
    const owner = await newWallet();
    const ix = await ticketIx(owner.address);
    const long = { ...ix, data: Uint8Array.from([...(ix.data ?? []), 0]) };
    expect(await relayError(buildTx([long]), [owner])).toBe("malformed ticket instruction");
  });

  it("passes the program's own error through, like the old server", async () => {
    mockRpc({
      getBalance: () => ({ ...ctxSlot, value: 1_000_000_000 }),
      sendTransaction: () => {
        throw {
          code: -32002,
          message: "Transaction simulation failed",
          data: {
            err: { InstructionError: [1, { Custom: 6001 }] },
            logs: ["Program log: AnchorError. Error Message: Round is locked."],
            accounts: null,
            unitsConsumed: 0,
            returnData: null,
          },
        };
      },
    });
    const owner = await newWallet();
    const signed = await partiallySignTransaction(
      [owner.keyPair],
      buildTx([await ticketIx(owner.address)]),
    );
    const res = await relay(signed, "10.1.2.1");
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe("Round is locked.");
  });

  it(`limits each owner to ${RELAY_PER_MINUTE} tickets a minute`, async () => {
    chainMock();
    const owner = await newWallet();
    const signed = await partiallySignTransaction(
      [owner.keyPair],
      buildTx([await ticketIx(owner.address)]),
    );
    for (let i = 0; i < RELAY_PER_MINUTE; i++) {
      expect((await relay(signed, "10.1.3.1")).status).toBe(200);
    }
    const res = await relay(signed, "10.1.3.1");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("checks the owner's signature before counting against their quota", async () => {
    chainMock();
    const victim = await newWallet();
    const unsigned = buildTx([await ticketIx(victim.address)]);
    for (let i = 0; i < RELAY_PER_MINUTE + 2; i++) {
      expect((await relay(unsigned, `10.1.4.${i}`)).status).toBe(400);
    }
    const signed = await partiallySignTransaction([victim.keyPair], unsigned);
    expect((await relay(signed, "10.1.4.200")).status).toBe(200);
  });

  it(`limits each network address to ${RELAY_PER_IP_PER_MINUTE} tickets a minute, whatever the owner`, async () => {
    chainMock();
    const ticket = async () => {
      const owner = await newWallet();
      return partiallySignTransaction([owner.keyPair], buildTx([await ticketIx(owner.address)]));
    };
    for (let i = 0; i < RELAY_PER_IP_PER_MINUTE; i++) {
      expect((await relay(await ticket(), "10.1.5.1")).status).toBe(200);
    }
    expect((await relay(await ticket(), "10.1.5.1")).status).toBe(429);
  });

  it("stops relaying when the hot key is below its SOL floor", async () => {
    const { sent } = chainMock({
      getBalance: () => ({ ...ctxSlot, value: Number(HOT_KEY_MIN_LAMPORTS) - 1 }),
    });
    const owner = await newWallet();
    const signed = await partiallySignTransaction(
      [owner.keyPair],
      buildTx([await ticketIx(owner.address)]),
    );
    const res = await relay(signed, "10.1.6.1");
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toBe("The relayer is out of devnet SOL, try later");
    expect(sent).toHaveLength(0);
  });

  it(`limits /prepare to ${PREPARE_PER_IP_PER_MINUTE} a minute per network address`, async () => {
    chainMock();
    const prepare = async () =>
      api("/api/v1/game/prepare", {
        body: { owner: (await newWallet()).address, roundId: 67, picks: 1 },
        headers: { "cf-connecting-ip": "10.1.7.1" },
      });
    for (let i = 0; i < PREPARE_PER_IP_PER_MINUTE; i++) expect((await prepare()).status).toBe(200);
    expect((await prepare()).status).toBe(429);
  });
});

describe("POST /api/v1/game/faucet", () => {
  const faucet = (owner: string, ip = "10.0.0.1") =>
    api("/api/v1/game/faucet", { body: { owner }, headers: { "cf-connecting-ip": ip } });

  it("transfers 50 play-USDC from the hot key's account (no minting) and confirms", async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    const res = await faucet(owner.address, "10.0.1.1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ amount: FAUCET_AMOUNT, confirmed: true });
    const tx = decode(sent[0] as string);
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (msg.version !== "legacy") throw new Error("expected legacy");
    const programs = msg.instructions.map((ix) => msg.staticAccounts[ix.programAddressIndex]);
    expect(programs).toEqual([
      COMPUTE_BUDGET_PROGRAM_ADDRESS,
      ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      TOKEN_PROGRAM_ADDRESS,
    ]);
    expect(msg.instructions[2]?.data?.[0]).toBe(12); // TransferChecked, not MintTo (7)
    expect(msg.staticAccounts[0]).toBe(hot.address);
  });

  it("refuses wallets that still have play-USDC", async () => {
    chainMock({
      getAccountInfo: () => ({ ...ctxSlot, value: account(tokenAccountBytes(30_000_000)) }),
    });
    const res = await faucet((await newWallet()).address, "10.0.2.1");
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe("You still have play-USDC");
  });

  it("has a 10-minute cooldown per wallet", async () => {
    chainMock();
    const owner = (await newWallet()).address;
    expect((await faucet(owner, "10.0.3.1")).status).toBe(200);
    const again = await faucet(owner, "10.0.3.2");
    expect(again.status).toBe(429);
    expect((await errorOf(again)).message).toBe("Try again in a few minutes");
  });

  it(`allows ${FAUCET_PER_IP_PER_HOUR} claims an hour per network address`, async () => {
    chainMock();
    for (let i = 0; i < FAUCET_PER_IP_PER_HOUR; i++) {
      expect((await faucet((await newWallet()).address, "10.0.4.1")).status).toBe(200);
    }
    const res = await faucet((await newWallet()).address, "10.0.4.1");
    expect(res.status).toBe(429);
  });

  it("gives the wallet its turn back when the send fails", async () => {
    let fail = true;
    chainMock({
      sendTransaction: () => {
        if (fail) throw new Error("node is behind");
        return randomSignature();
      },
    });
    const owner = (await newWallet()).address;
    expect((await faucet(owner, "10.0.5.1")).status).not.toBe(200);
    fail = false;
    expect((await faucet(owner, "10.0.5.1")).status).toBe(200);
  });

  it("checks the wallet's cooldown before spending the network's quota", async () => {
    chainMock();
    const owner = (await newWallet()).address;
    expect((await faucet(owner, "10.0.6.1")).status).toBe(200);
    for (let i = 0; i < FAUCET_PER_IP_PER_HOUR + 5; i++) {
      expect((await faucet(owner, "10.0.6.1")).status).toBe(429);
    }
    expect((await faucet((await newWallet()).address, "10.0.6.1")).status).toBe(200);
  });

  it("refuses in production when Turnstile has no secret (fails closed)", async () => {
    chainMock();
    const res = await apiWithEnv(
      "/api/v1/game/faucet",
      { ENVIRONMENT: "production", TURNSTILE_SECRET: undefined },
      { owner: (await newWallet()).address },
    );
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toBe("Human check is not set up yet");
  });

  it("asks for a valid Turnstile token for this site and action when the secret is set", async () => {
    const checked: string[] = [];
    chainMock({
      turnstile: (p) => {
        const body = p[0] as { secret: string; response: string };
        checked.push(body.response);
        return {
          success: body.secret === "s" && body.response.endsWith("good-token"),
          hostname: body.response.startsWith("other-") ? "evil.test" : "safecrack.test",
          action: "faucet",
        };
      },
    });
    const on = { TURNSTILE_SECRET: "s" };
    const owner = (await newWallet()).address;
    let res = await apiWithEnv("/api/v1/game/faucet", on, { owner });
    expect(res.status).toBe(403);
    res = await apiWithEnv("/api/v1/game/faucet", on, { owner, turnstileToken: "bad-token" });
    expect(res.status).toBe(403);
    res = await apiWithEnv("/api/v1/game/faucet", on, {
      owner,
      turnstileToken: "other-good-token",
    });
    expect(res.status).toBe(403);
    res = await apiWithEnv("/api/v1/game/faucet", on, { owner, turnstileToken: "good-token" });
    expect(res.status).toBe(200);
    expect(checked).toEqual(["bad-token", "other-good-token", "good-token"]);
  });
});

describe("POST /api/v1/game/feedback", () => {
  it("stores an answer in D1 and refuses an empty one", async () => {
    const owner = (await newWallet()).address;
    const ok = await api("/api/v1/game/feedback", {
      body: { owner, rounds: 3, answer: "  fun!  " },
    });
    expect(ok.status).toBe(200);
    const row = await env.DB.prepare("SELECT rounds, answer FROM feedback WHERE wallet = ?")
      .bind(owner)
      .first();
    expect(row).toEqual({ rounds: 3, answer: "fun!" });
    const empty = await api("/api/v1/game/feedback", { body: { owner, rounds: 3, answer: " " } });
    expect(empty.status).toBe(400);
    expect((await errorOf(empty)).message).toBe("empty answer");
  });

  it(`limits each network address to ${FEEDBACK_PER_IP_PER_HOUR} answers an hour, whatever the owner`, async () => {
    const send = async () =>
      api("/api/v1/game/feedback", {
        body: { owner: (await newWallet()).address, rounds: 1, answer: "hi" },
        headers: { "cf-connecting-ip": "10.3.0.1" },
      });
    for (let i = 0; i < FEEDBACK_PER_IP_PER_HOUR; i++) expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
  });
});

describe("app routes", () => {
  it("serves the app shell for /play/<route> but not for files", () => {
    expect(isAppRoute("/play/tail")).toBe(true);
    expect(isAppRoute("/play/vault/12")).toBe(true);
    expect(isAppRoute("/play/assets/app.js")).toBe(false);
    expect(isAppRoute("/assets/x.css")).toBe(false);
  });
});

describe("configuration", () => {
  it("fails clearly when RPC_URL is missing instead of falling back to public devnet", async () => {
    const res = await apiWithEnv(
      "/api/v1/game/prepare",
      { RPC_URL: undefined },
      {
        owner: (await newWallet()).address,
        roundId: 1,
        picks: 1,
      },
    );
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toMatch(/RPC_URL/);
  });

  it("fails clearly when the hot key is missing", async () => {
    const res = await apiWithEnv(
      "/api/v1/game/faucet",
      { HOT_KEY: undefined },
      { owner: (await newWallet()).address },
    );
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toBe("The relayer is not set up yet");
  });
});
