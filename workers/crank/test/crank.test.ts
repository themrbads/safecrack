import { CronBudgetExceeded } from "../../platform/src/lib/cron-budget";
import { env, SELF, runInDurableObject } from "cloudflare:test";
import { NonRetryableError } from "cloudflare:workflows";
import { backoffMs, RpcError, RpcUnavailable } from "@safecrack/shared/rpc-failover";
import type { Action } from "@safecrack/shared/crank-plan";
import { beforeEach, describe, expect, it } from "vitest";
import { OtherCrankActive } from "../src/chain/errors";
import { opsSigner } from "../src/chain/tx";
import { MINT, POOLS } from "../src/deployment";
import { resolveMode } from "../src/env";
import { type ExecDeps, makeGuard, performAction } from "../src/exec";
import { runLifecycle } from "../src/lifecycle";
import { type CrankLoop, loopPass, OFF_RECHECK_SECS } from "../src/loop";
import { poolsFor } from "../src/runtime";
import { redact } from "../src/log";
import { insertRun } from "../src/store";
import { runTick, type TickDeps } from "../src/tick";
import { FakeChain, NOW, noSleep, POOL, roundAddr, TICKET_ADDRS, TICKET_BYTES } from "./world";

const signer = await opsSigner(env.OPS_KEY);
const OPS = signer.address as string;
const FIRST_LOCK = NOW - 5000;

const noValidPrice = () =>
  new RpcError(-32002, "Transaction simulation failed", {
    logs: ["Program log: AnchorError thrown. Error Code: NoValidPrice. Error Number: 6010."],
  });
const programError = (name: string) =>
  new RpcError(-32002, "Transaction simulation failed", {
    logs: [`Program log: Error Code: ${name}.`],
  });

function execDeps(chain: FakeChain, over: Partial<ExecDeps> = {}): ExecDeps {
  return {
    db: env.DB,
    chain,
    signer,
    pools: POOLS,
    opsAddress: OPS,
    mint: MINT,
    source: "loop",
    now: () => NOW,
    sleep: noSleep,
    guard: async () => {},
    ...over,
  };
}

/** A pool with round 5 open (locked 500 s ago, ends in 400 s) and round 4 closed. */
async function openWorld(chain: FakeChain, round: { end?: boolean; endTs?: number } = {}) {
  chain.setPool({
    firstLockTs: FIRST_LOCK,
    nextRound: 6,
    lastOpened: 5,
    lastClosed: 4,
  });
  chain.setOps(5);
  await chain.setRound({
    id: 4,
    prev: 3,
    lockTs: NOW - 1400,
    endTs: NOW - 500,
    state: 1,
    start: true,
    end: true,
  });
  await chain.setRound({
    id: 5,
    prev: 4,
    lockTs: NOW - 500,
    endTs: round.endTs ?? NOW + 400,
    start: true,
    end: round.end,
  });
}

const record = (roundAddress: string, phase: 0 | 1): Action => ({
  type: "record_price",
  pool: POOL,
  round: roundAddress,
  roundId: 5,
  phase,
});

beforeEach(async () => {
  await env.DB.batch(
    ["crank_lease", "crank_runs", "crank_shadow_log", "crank_state"].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});

const count = async (table: string) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{
      n: number;
    }>()
  )?.n;

describe("performAction", () => {
  it("records a price once, and finds it already done the second time", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: false,
    });
    const r = await roundAddr(5);
    const first = await performAction(execDeps(chain), record(r, 0));
    expect(first.status).toBe("confirmed");
    expect(chain.sent).toHaveLength(1);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: true,
    });
    const again = await performAction(execDeps(chain), record(r, 0));
    expect(again).toEqual({ status: "skipped", code: "already_recorded" });
    expect(chain.sent).toHaveLength(1);
    expect(await count("crank_runs")).toBe(1);
  });

  it("without a signer (shadow mode) nothing is ever sent", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: false,
    });
    const out = await performAction(
      execDeps(chain, { signer: null }),
      record(await roundAddr(5), 0),
    );
    expect(out).toMatchObject({ status: "failed", code: "no_signer" });
    expect(chain.sent).toHaveLength(0);
    expect(chain.hashes).toBe(0);
  });

  it("backs off after a rate limit and then sends", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: false,
    });
    chain.blockhashErrors = [new RpcUnavailable("every RPC endpoint failed, last status 429")];
    const waits: number[] = [];
    const out = await performAction(
      execDeps(chain, { sleep: async (ms) => void waits.push(ms) }),
      record(await roundAddr(5), 0),
    );
    expect(out.status).toBe("confirmed");
    expect(waits[0]).toBeGreaterThanOrEqual(backoffMs(0, { random: () => 0 }));
    expect(chain.sent).toHaveLength(1);
  });

  it("rebuilds with a fresh blockhash when the first one expired", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: false,
    });
    chain.errors = [new RpcError(-32002, "Transaction simulation failed: Blockhash not found")];
    const out = await performAction(execDeps(chain), record(await roundAddr(5), 0));
    expect(out.status).toBe("confirmed");
    expect(chain.hashes).toBe(2);
    expect(chain.sent).toHaveLength(1);
  });

  it("NoValidPrice is 'not yet', RoundNotOpen is 'already done', a broke wallet is fatal", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: false,
    });
    const r = await roundAddr(5);
    chain.errors = [noValidPrice()];
    expect(await performAction(execDeps(chain), record(r, 0))).toEqual({
      status: "waiting",
      code: "NoValidPrice",
    });
    chain.errors = [programError("RoundNotOpen")];
    expect(await performAction(execDeps(chain), record(r, 0))).toEqual({
      status: "skipped",
      code: "RoundNotOpen",
    });
    chain.errors = [
      new RpcError(-32002, "Attempt to debit an account but found no record of a prior credit."),
    ];
    expect(await performAction(execDeps(chain), record(r, 0))).toEqual({
      status: "failed",
      code: "low_balance",
      fatal: true,
    });
  });

  it("a stale chain answer is not acted on twice: the closed round is skipped", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 900,
      endTs: NOW - 10,
      state: 1,
      start: true,
      end: true,
    });
    const r = await roundAddr(5);
    const out = await performAction(execDeps(chain), {
      type: "settle",
      pool: POOL,
      round: r,
      roundId: 5,
    });
    expect(out).toEqual({ status: "skipped", code: "already_closed" });
    expect(chain.sent).toHaveLength(0);
  });

  it("claims only the tickets that still exist, in one transaction", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    const r = await roundAddr(5);
    chain.set(TICKET_ADDRS[0] as string, TICKET_BYTES);
    chain.set(TICKET_ADDRS[1] as string, TICKET_BYTES);
    const claim: Action = {
      type: "claim",
      pool: POOL,
      round: r,
      roundId: 5,
      tickets: TICKET_ADDRS.slice(0, 3),
    };
    expect((await performAction(execDeps(chain), claim)).status).toBe("confirmed");
    expect(chain.sent).toHaveLength(1);
    chain.accountsMap.delete(TICKET_ADDRS[0] as string);
    chain.accountsMap.delete(TICKET_ADDRS[1] as string);
    expect(await performAction(execDeps(chain), claim)).toEqual({
      status: "skipped",
      code: "already_claimed",
    });
    expect(chain.sent).toHaveLength(1);
  });
});

describe("single-writer guard", () => {
  it("refuses to send while a signature this Worker did not send is fresh", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 10,
      endTs: NOW + 890,
      start: false,
    });
    chain.recent = [{ signature: "railway-sig", blockTime: NOW - 30, failed: false }];
    const deps = execDeps(chain, {
      guard: makeGuard(chain, env.DB, OPS, () => NOW),
    });
    await expect(performAction(deps, record(await roundAddr(5), 0))).rejects.toBeInstanceOf(
      OtherCrankActive,
    );
    expect(chain.sent).toHaveLength(0);
  });

  it("lets its own recent signatures through, and ignores old ones", async () => {
    const chain = new FakeChain();
    await insertRun(env.DB, {
      action: record("r", 0),
      status: "confirmed",
      signature: "mine",
      source: "loop",
      startedAt: NOW - 20,
    });
    chain.recent = [
      { signature: "mine", blockTime: NOW - 20, failed: false },
      { signature: "ancient", blockTime: NOW - 3600, failed: false },
    ];
    await expect(makeGuard(chain, env.DB, OPS, () => NOW)()).resolves.toBeUndefined();
  });
});

describe("secrets", () => {
  it("redaction cuts a key array and a long base58 string", () => {
    const key = JSON.stringify(Array.from({ length: 64 }, (_, i) => i + 1));
    const b58 = "5".repeat(88);
    const out = redact(`key ${key} sig ${b58} ok`);
    expect(out).not.toContain("[1,2,3");
    expect(out).not.toContain(b58);
    expect(out).toContain("ok");
  });

  it("a bad OPS_KEY error never quotes the key", async () => {
    await expect(opsSigner("[7,7,7]")).rejects.toThrow(/OPS_KEY/);
    await opsSigner("[7,7,7]").catch((e) => expect(String(e.message)).not.toContain("7,7,7"));
    await opsSigner(env.OPS_KEY);
  });

  it("modes: live needs the flag AND the key, shadow needs no key, default is off", () => {
    expect(resolveMode({})).toMatchObject({ mode: "off" });
    expect(resolveMode({ FEATURE_CRANK_SHADOW: "on" })).toEqual({
      mode: "shadow",
    });
    expect(resolveMode({ FEATURE_CRANK_LIVE: "on" })).toMatchObject({
      mode: "off",
    });
    expect(resolveMode({ FEATURE_CRANK_LIVE: "on", OPS_KEY: "[]" })).toEqual({
      mode: "live",
    });
    expect(resolveMode({ FEATURE_CRANK_LIVE: "true", FEATURE_CRANK_SHADOW: "1" })).toMatchObject({
      mode: "off",
    });
  });
});

function tickDeps(chain: FakeChain, over: Partial<TickDeps> = {}): TickDeps {
  const created = new Set<string>();
  return {
    mode: "shadow",
    db: env.DB,
    chain,
    pools: POOLS,
    opsAddress: OPS,
    mint: MINT,
    signer: null,
    now: () => NOW,
    sleep: noSleep,
    startLifecycle: async (p) =>
      created.has(p.round) ? "exists" : (created.add(p.round), "created"),
    epoch: 1,
    ...over,
  };
}

describe("runTick", () => {
  it("shadow mode records the plan, sends nothing and is the same the second time", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    const res = await runTick(tickDeps(chain));
    expect(res.planned).toBe(2); // opens for rounds 6 and 7
    expect(chain.sent).toHaveLength(0);
    expect(chain.hashes).toBe(0);
    const keys = await env.DB.prepare("SELECT action_key FROM crank_shadow_log ORDER BY id").all<{
      action_key: string;
    }>();
    expect(keys.results.map((r) => r.action_key)).toEqual([
      `open_round:${POOL}:6`,
      `open_round:${POOL}:7`,
    ]);
    await runTick(tickDeps(chain));
    expect(await count("crank_shadow_log")).toBe(2);
    expect(await count("crank_runs")).toBe(0);
    expect(res.nextWakeAt).toBeGreaterThan(NOW);
    expect(res.nextWakeAt).toBeLessThanOrEqual(NOW + 300);
  });

  it("off mode does not even read the chain", async () => {
    const chain = new FakeChain();
    const res = await runTick(tickDeps(chain, { mode: "off" }));
    expect(res.planned).toBe(0);
    expect(chain.reads).toBe(0);
  });

  it("live mode opens rounds once, starts one Workflow per round, and does not repeat itself", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    const started: number[] = [];
    const deps = tickDeps(chain, {
      mode: "live",
      signer,
      startLifecycle: async (p) => {
        started.push(p.roundId);
        return started.filter((x) => x === p.roundId).length > 1 ? "exists" : "created";
      },
    });
    const first = await runTick(deps);
    expect(first.sent).toBe(2);
    expect(first.started).toBe(1);
    expect(started).toEqual([5]);
    // Same world again (the fake does not create the rounds): the recent run stops a second send.
    const second = await runTick(deps);
    expect(second.sent).toBe(0);
    expect(chain.sent).toHaveLength(2);
    expect(second.started).toBe(0);
  });

  it("price recording and closing are left to the Workflow until the backstop age", async () => {
    const chain = new FakeChain();
    await openWorld(chain, { endTs: NOW - 5, end: false });
    const first = await runTick(tickDeps(chain, { mode: "live", signer }));
    // only the two opens: the end price is the Workflow's job for now
    expect(first.sent).toBe(2);
    let t = NOW + 50;
    const later = await runTick(tickDeps(chain, { mode: "live", signer, now: () => t }));
    expect(later.sent).toBe(1); // the backstop recorded the end price itself
    expect(chain.sent).toHaveLength(3);
    t += 1;
  });

  it("a lagging RPC answer (older slot than already seen) is not trusted", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    const res = await runTick(tickDeps(chain, { mode: "live", signer, minSlot: chain.slot + 500 }));
    expect(res.sent).toBe(0);
    expect(res.notes.join()).toMatch(/stale/);
    expect(chain.sent).toHaveLength(0);
    expect(res.nextWakeAt).toBe(NOW + 5);
  });

  it("a broke ops wallet stops the pass and retries slowly", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    chain.errors = [
      new RpcError(-32002, "Attempt to debit an account but found no record of a prior credit."),
    ];
    const res = await runTick(tickDeps(chain, { mode: "live", signer }));
    expect(res.stopped).toBe("low_balance");
    expect(res.nextWakeAt).toBe(NOW + 60);
  });
});

describe("loopPass", () => {
  const shadowEnv = {
    ...env,
    FEATURE_CRANK_SHADOW: "on",
    FEATURE_CRANK_LIVE: "off",
  };
  const pass = (chain: FakeChain | (() => never), over: Record<string, unknown> = {}) =>
    loopPass({
      env: shadowEnv as never,
      holder: "loop-a",
      now: () => NOW,
      chain: typeof chain === "function" ? chain : () => chain,
      sleep: noSleep,
      failures: 0,
      opsAddress: OPS,
      ...over,
    });

  it("both flags off: no chain access at all, and it re-checks later", async () => {
    const out = await loopPass({
      env: {
        ...env,
        FEATURE_CRANK_SHADOW: "off",
        FEATURE_CRANK_LIVE: "off",
      } as never,
      holder: "a",
      now: () => NOW,
      chain: () => {
        throw new Error("the chain must not be touched");
      },
      failures: 0,
    });
    expect(out.nextAlarmAt).toBe(NOW + OFF_RECHECK_SECS);
    expect(OFF_RECHECK_SECS).toBeLessThanOrEqual(60);
    expect(await count("crank_lease")).toBe(0);
  });

  it("live flag on but no key: still off, nothing signs", async () => {
    const out = await loopPass({
      env: { ...env, FEATURE_CRANK_LIVE: "on", OPS_KEY: undefined } as never,
      holder: "a",
      now: () => NOW,
      chain: () => {
        throw new Error("the chain must not be touched");
      },
      failures: 0,
    });
    expect(out.nextAlarmAt).toBe(NOW + OFF_RECHECK_SECS);
  });

  it("hands the chain a counted fetch, and a spent budget re-arms soon without a failure", async () => {
    let given: typeof fetch | undefined;
    const out = await pass(
      (() => {
        throw new CronBudgetExceeded();
      }) as never,
      {
        failures: 2,
        chain: (f?: typeof fetch) => {
          given = f;
          throw new CronBudgetExceeded();
        },
      },
    );
    expect(typeof given).toBe("function");
    expect(out.nextAlarmAt).toBe(NOW + 15);
    expect(out.failures).toBe(2);
  });

  it("two loops, one lease: the second does nothing until the first one's lease runs out", async () => {
    const chainA = new FakeChain();
    await openWorld(chainA);
    const a = await pass(chainA);
    expect(a.tick?.planned).toBe(2);
    const chainB = new FakeChain();
    const b = await pass(chainB, { holder: "loop-b" });
    expect(b.tick).toBeUndefined();
    expect(chainB.reads).toBe(0);
    expect(b.nextAlarmAt).toBe(NOW + 60);
    // A's lease expires; B takes over with a new epoch.
    await openWorld(chainB);
    const later = await pass(chainB, {
      holder: "loop-b",
      now: () => NOW + 1000,
    });
    expect(later.tick).toBeDefined();
    const lease = await env.DB.prepare("SELECT holder, epoch FROM crank_lease").first<{
      holder: string;
      epoch: number;
    }>();
    expect(lease).toEqual({ holder: "loop-b", epoch: 2 });
  });

  it("an error in a pass never ends the loop: it is logged, counted and the next try is scheduled", async () => {
    const out = await pass(() => {
      throw new RpcUnavailable("every RPC endpoint failed");
    });
    expect(out.failures).toBe(1);
    expect(out.nextAlarmAt).toBeGreaterThan(NOW);
    const err = await env.DB.prepare(
      "SELECT value FROM crank_state WHERE key = 'last_error'",
    ).first<{ value: string }>();
    expect(JSON.parse(err?.value ?? "{}")).toMatchObject({
      name: "RpcUnavailable",
      failures: 1,
    });
  });

  it("a key that is not the ops wallet's never signs", async () => {
    const chain = new FakeChain();
    await openWorld(chain);
    const out = await loopPass({
      env: { ...env, FEATURE_CRANK_LIVE: "on" } as never,
      holder: "a",
      now: () => NOW,
      chain: () => chain as never,
      failures: 0,
      // default opsAddress is deployments/devnet.json's ops, which is not the throwaway test key
    });
    expect(out.failures).toBe(1);
    expect(chain.sent).toHaveLength(0);
  });
});

describe("CrankLoop alarm", () => {
  it("ensureAlarm arms once; an alarm that fails still arms the next one", async () => {
    const stub = env.CRANK_LOOP.get(
      env.CRANK_LOOP.idFromName("test-loop"),
    ) as unknown as DurableObjectStub<CrankLoop>;
    const first = await stub.ensureAlarm();
    expect(first.created).toBe(true);
    expect((await stub.ensureAlarm()).created).toBe(false);
    await runInDurableObject(stub, async (instance, state) => {
      // No RPC endpoint configured: the pass throws inside the alarm.
      (instance as unknown as { env: unknown }).env = {
        ...env,
        FEATURE_CRANK_SHADOW: "on",
        RPC_URLS: "",
        RPC_URL: "",
      };
      await state.storage.deleteAlarm();
      await (instance as unknown as CrankLoop).alarm();
      const armed = await state.storage.getAlarm();
      expect(armed).not.toBeNull();
      expect(armed as number).toBeGreaterThan(Date.now());
      expect(await state.storage.get("failures")).toBe(1);
    });
  });
});

describe("one-pool live canary", () => {
  const all = [
    { address: "A", vault: "va", name: "crypto", retired: false },
    { address: "B", vault: "vb", name: "sports", retired: false },
  ];
  it("live mode with CRANK_LIVE_POOLS drives only the listed pools; shadow and unset drive all", () => {
    expect(poolsFor({ CRANK_LIVE_POOLS: " B ," }, "live", all).map((p) => p.address)).toEqual([
      "B",
    ]);
    expect(poolsFor({ CRANK_LIVE_POOLS: "B" }, "shadow", all)).toHaveLength(2);
    expect(poolsFor({}, "live", all)).toHaveLength(2);
    expect(poolsFor({ CRANK_LIVE_POOLS: "" }, "live", all)).toHaveLength(2);
    expect(poolsFor({ CRANK_LIVE_POOLS: "nope" }, "live", all)).toEqual([]);
  });
});

describe("CrankLoop mode change", () => {
  const stubFor = (name: string) =>
    env.CRANK_LOOP.get(env.CRANK_LOOP.idFromName(name)) as unknown as DurableObjectStub<CrankLoop>;

  it("the cron pulls a far-away alarm forward when the mode changed (flag flip or OPS_KEY deleted)", async () => {
    const stub = stubFor("flip-loop");
    await runInDurableObject(stub, async (instance, state) => {
      const live = { ...env, FEATURE_CRANK_LIVE: "on", OPS_KEY: "[1]" };
      (instance as unknown as { env: unknown }).env = live;
      // The last pass ran live and went to sleep for the full heartbeat.
      await state.storage.put("mode", "live");
      await state.storage.setAlarm(Date.now() + 300_000);
      const loop = instance as unknown as CrankLoop;
      // Same mode: the sleeping alarm is left alone.
      expect((await loop.ensureAlarm()).armedAt).toBeGreaterThan(Date.now() + 200_000);
      // Kill switch 1: the flag is turned off.
      (instance as unknown as { env: unknown }).env = {
        ...live,
        FEATURE_CRANK_LIVE: "off",
      };
      const pulled = await loop.ensureAlarm();
      expect(pulled.armedAt).toBeLessThanOrEqual(Date.now() + 1_500);
      expect(await state.storage.getAlarm()).toBe(pulled.armedAt);
      // Kill switch 2: OPS_KEY deleted while the flag is still on.
      await state.storage.put("mode", "live");
      await state.storage.setAlarm(Date.now() + 300_000);
      (instance as unknown as { env: unknown }).env = {
        ...live,
        OPS_KEY: undefined,
      };
      expect((await loop.ensureAlarm()).armedAt).toBeLessThanOrEqual(Date.now() + 1_500);
    });
  });

  it("an off loop is noticed within OFF_RECHECK_SECS: shadow turned on is picked up on the next pass", async () => {
    const stub = stubFor("off-to-shadow-loop");
    await runInDurableObject(stub, async (instance, state) => {
      (instance as unknown as { env: unknown }).env = { ...env };
      await (instance as unknown as CrankLoop).alarm();
      const armed = (await state.storage.getAlarm()) as number;
      expect(armed - Date.now()).toBeLessThanOrEqual(OFF_RECHECK_SECS * 1000);
      expect(await state.storage.get("mode")).toBe("off");
      (instance as unknown as { env: unknown }).env = {
        ...env,
        FEATURE_CRANK_SHADOW: "on",
      };
      await state.storage.setAlarm(Date.now() + 50_000);
      const pulled = await (instance as unknown as CrankLoop).ensureAlarm();
      expect(pulled.armedAt).toBeLessThanOrEqual(Date.now() + 1_500);
    });
  });
});

describe("shadow endpoint paging", () => {
  it("flags a cut-short list and pages on, oldest first, so no newest plan is dropped", async () => {
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 5; i++)
      await env.DB.prepare(
        "INSERT INTO crank_shadow_log (action_key, action, pool, planned_at) VALUES (?1, 'settle', 'P', ?2)",
      )
        .bind(`page-test:${i}`, now - 100 + i)
        .run();
    const get = async (q: string) =>
      (await (await SELF.fetch(`https://crank.test/shadow?hours=1${q}`)).json()) as {
        rows: { id: number; key: string }[];
        truncated: boolean;
        nextAfter: number | null;
      };
    const a = await get("&limit=3");
    expect(a.rows.map((r) => r.key)).toEqual(["page-test:0", "page-test:1", "page-test:2"]);
    expect(a.truncated).toBe(true);
    const b = await get(`&limit=3&after=${a.nextAfter}`);
    expect(b.rows.map((r) => r.key)).toEqual(["page-test:3", "page-test:4"]);
    expect(b.truncated).toBe(false);
    expect(b.nextAfter).toBeNull();
  });
});

describe("status endpoint", () => {
  it("is read-only and shows no secret", async () => {
    const res = await SELF.fetch("https://crank.test/status");
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ ok: true, mode: "off" });
    expect(text).not.toContain(env.OPS_KEY as string);
    expect(text).not.toContain("rpc.test");
    expect((await SELF.fetch("https://crank.test/status", { method: "POST" })).status).toBe(405);
    expect((await SELF.fetch("https://crank.test/nope")).status).toBe(404);
    expect((await SELF.fetch("https://crank.test/shadow?hours=1")).status).toBe(200);
  });
});

// ---- the Workflow ---------------------------------------------------------------------------------

function fakeStep(trace: string[]) {
  return {
    async do(name: string, a: unknown, b?: unknown) {
      const fn = (typeof a === "function" ? a : b) as () => Promise<unknown>;
      const limit =
        typeof a === "function" ? 0 : ((a as { retries?: { limit: number } }).retries?.limit ?? 0);
      for (let i = 0; ; i++) {
        try {
          const v = await fn();
          trace.push(name);
          return v;
        } catch (e) {
          if (e instanceof NonRetryableError || i >= limit) throw e;
          trace.push(`retry:${name}`);
        }
      }
    },
    async sleep(name: string) {
      trace.push(`sleep:${name}`);
    },
    async sleepUntil(name: string) {
      trace.push(`until:${name}`);
    },
  } as never;
}

describe("RoundLifecycle", () => {
  const params = async () => ({
    pool: POOL,
    round: await roundAddr(5),
    roundId: 5,
  });

  async function lifecycleWorld(chain: FakeChain, over: { start?: boolean; end?: boolean } = {}) {
    chain.setPool({
      firstLockTs: FIRST_LOCK,
      nextRound: 6,
      lastOpened: 5,
      lastClosed: 4,
    });
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 1000,
      endTs: NOW - 100,
      start: over.start,
      end: over.end,
    });
    chain.ticketsByRound.set(await roundAddr(5), TICKET_ADDRS);
    for (const t of TICKET_ADDRS) chain.set(t, TICKET_BYTES);
  }

  it("records both prices, settles and pays every ticket in batches", async () => {
    const chain = new FakeChain();
    await lifecycleWorld(chain);
    chain.onSend = async (n) => {
      const base = { id: 5, prev: 4, lockTs: NOW - 1000, endTs: NOW - 100 };
      if (n === 1) await chain.setRound({ ...base, start: true });
      if (n === 2) await chain.setRound({ ...base, start: true, end: true });
      if (n === 3) await chain.setRound({ ...base, start: true, end: true, state: 1 });
      if (n >= 4) for (const t of TICKET_ADDRS.slice(0, (n - 3) * 3)) chain.accountsMap.delete(t);
    };
    const trace: string[] = [];
    const out = await runLifecycle(
      fakeStep(trace),
      await params(),
      execDeps(chain, { source: "workflow" }),
      () => NOW * 1000,
    );
    expect(out).toEqual({ closed: "settled", claimed: 4 });
    expect(chain.sent).toHaveLength(5); // price, price, settle, claim x2 (4 tickets, 3 per tx)
    expect(trace).toEqual(
      expect.arrayContaining(["price-0-0", "price-1-0", "close-0", "claim-0", "claim-1"]),
    );
  });

  it("run again on a finished round, it sends nothing", async () => {
    const chain = new FakeChain();
    await lifecycleWorld(chain, { start: true, end: true });
    await chain.setRound({
      id: 5,
      prev: 4,
      lockTs: NOW - 1000,
      endTs: NOW - 100,
      state: 1,
      start: true,
      end: true,
    });
    chain.ticketsByRound.clear();
    const out = await runLifecycle(
      fakeStep([]),
      await params(),
      execDeps(chain, { source: "workflow" }),
      () => NOW * 1000,
    );
    expect(out).toEqual({ closed: "already", claimed: 0 });
    expect(chain.sent).toHaveLength(0);
  });

  it("a price that never becomes valid ends in a void after the window", async () => {
    const chain = new FakeChain();
    await lifecycleWorld(chain);
    chain.ticketsByRound.clear();
    chain.errors = [noValidPrice(), noValidPrice()]; // both price attempts are refused
    const out = await runLifecycle(
      fakeStep([]),
      await params(),
      execDeps(chain, { source: "workflow" }),
      () => NOW * 1000,
    );
    expect(out.closed).toBe("void");
    expect(chain.sent).toHaveLength(1); // only the void went through
  });

  it("a step that hits a rate limit is retried by the step policy", async () => {
    const chain = new FakeChain();
    await lifecycleWorld(chain, { start: true, end: true });
    chain.ticketsByRound.clear();
    chain.readErrors = [new RpcUnavailable("every RPC endpoint failed, last status 429")];
    const trace: string[] = [];
    const out = await runLifecycle(
      fakeStep(trace),
      await params(),
      execDeps(chain, { source: "workflow" }),
      () => NOW * 1000,
    );
    expect(trace[0]).toBe("retry:load");
    expect(out.closed).toBe("settled");
  });

  it("a fatal error stops the Workflow instead of retrying forever", async () => {
    const chain = new FakeChain();
    await lifecycleWorld(chain, { start: true, end: true });
    chain.errors = [
      new RpcError(-32002, "Attempt to debit an account but found no record of a prior credit."),
    ];
    await expect(
      runLifecycle(
        fakeStep([]),
        await params(),
        execDeps(chain, { source: "workflow" }),
        () => NOW * 1000,
      ),
    ).rejects.toBeInstanceOf(NonRetryableError);
  });

  it("with the other crank still active the step fails and waits, it never sends", async () => {
    const chain = new FakeChain();
    await lifecycleWorld(chain, { start: true, end: true });
    const guard = async () => {
      throw new OtherCrankActive(NOW);
    };
    await expect(
      runLifecycle(
        fakeStep([]),
        await params(),
        execDeps(chain, { source: "workflow", guard }),
        () => NOW * 1000,
      ),
    ).rejects.toThrow(/other crank active/);
    expect(chain.sent).toHaveLength(0);
  });
});
