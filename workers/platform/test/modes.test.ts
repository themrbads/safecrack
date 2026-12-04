import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { modeForPool } from "@safecrack/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import type { DecodedTx } from "../src/indexer/decode";
import worker from "../src/index";
import type { Env } from "../src/lib/env";
import { MODE_POOLS, type ModePoolEntry } from "../src/lib/game/deployment";
import { MAX_LIVE_POOLS, modeIndexFor, resetModesCache } from "../src/modes/registry";
import { BASE, newWallet, randomAddress, randomSignature, signText } from "./helpers";

const MAIN = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
const ON: Partial<Env> = { FEATURE_MODES: "on" };
const now = () => Math.floor(Date.now() / 1000);

async function call(
  path: string,
  overrides: Partial<Env> = {},
  init: { body?: unknown; cookie?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "cf-connecting-ip": `10.7.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}`,
  };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  const ctx = createExecutionContext();
  const req = new Request(`${BASE}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const res = await worker.fetch(
    req as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

async function signIn(): Promise<{ wallet: string; cookie: string }> {
  const w = await newWallet();
  const start = (await (
    await call("/api/v1/auth/nonce", {}, { body: { address: w.address } })
  ).json()) as {
    message: string;
  };
  const signature = await signText(w, start.message);
  const res = await call(
    "/api/v1/auth/verify",
    {},
    {
      body: { address: w.address, message: start.message, signature },
    },
  );
  expect(res.status).toBe(200);
  return { wallet: w.address, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
}

const legs = (off = 0) =>
  JSON.stringify(
    Array.from({ length: 5 }, (_, i) => ({
      kind: i >= 5 - off ? 4 : 0,
      a: 0,
      b: 0,
      bps: 0,
      label: `call ${i}`,
    })),
  );

async function addPool(address: string, o: { off?: number; carry?: number } = {}) {
  await env.DB.prepare(
    `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps, round_secs,
       price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs, carry, created_sig, created_slot)
     VALUES (?, 9, ?, 0, ?, ?, 5000000, 500, 300, 180, 8, 2, ?, 0, ?, ?, ?, 1)`,
  )
    .bind(
      address,
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
      legs(o.off),
      o.carry ?? 0,
      randomSignature(),
    )
    .run();
}

async function addMode(pool: string, o: Record<string, unknown> = {}) {
  const row = {
    mode: "beginner",
    title: "Starter vault",
    theme: "{}",
    schedule: '{"type":"always"}',
    starts_at: null,
    ends_at: null,
    sponsor_wallet: null,
    sponsor_name: null,
    tag: null,
    status: "live",
    ...o,
  };
  await env.DB.prepare(
    `INSERT INTO vault_modes (pool, mode, title, theme, schedule, starts_at, ends_at, sponsor_wallet,
       sponsor_name, tag, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
  )
    .bind(
      pool,
      row.mode,
      row.title,
      row.theme,
      row.schedule,
      row.starts_at,
      row.ends_at,
      row.sponsor_wallet,
      row.sponsor_name,
      row.tag,
      row.status,
    )
    .run();
}

function fundTx(
  pool: string,
  funder: string,
  amount: number,
  carry: number,
  slot = 100,
): DecodedTx {
  return {
    signature: randomSignature(),
    slot,
    blockTime: now(),
    ok: true,
    logsComplete: true,
    tokenDeltas: new Map(),
    ixs: [
      {
        ixIndex: 1,
        call: 0,
        inner: false,
        name: "fund_pot",
        args: { amount: BigInt(amount) },
        accounts: {
          pool,
          funder,
          funder_token: randomAddress(),
          vault: randomAddress(),
          mint: randomAddress(),
        },
        events: [
          {
            name: "PotFunded",
            data: { pool, funder, amount: BigInt(amount), carry: BigInt(carry) },
          },
        ],
      },
    ],
  };
}

type ModesBody = {
  enabled: boolean;
  items: {
    id: string;
    mode: string;
    phase: string;
    sponsor: unknown;
    opensAt: number | null;
    pool: { liveCalls: number; pot: string };
  }[];
};

beforeEach(async () => {
  resetModesCache();
  await env.DB.batch(
    ["vault_modes", "pools", "rounds", "chain_events", "indexed_txs"].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});

describe("GET /api/v1/modes", () => {
  it("is a 404 while FEATURE_MODES is off, for the list and for one vault", async () => {
    const pool = randomAddress();
    await addPool(pool);
    await addMode(pool);
    expect((await call("/api/v1/modes")).status).toBe(404);
    expect((await call(`/api/v1/modes/${pool}`)).status).toBe(404);
  });

  it("shows when the soonest open vault locks, and null when none is open", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    await addPool(a);
    await addPool(b);
    await addMode(a);
    await addMode(b);
    const t = now();
    for (const [pool, lock, state] of [
      [a, t + 900, 0],
      [a, t + 300, 0],
      [a, t - 100, 0], // already locked
      [b, t + 100, 1], // settled
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO rounds (address, pool, round_id, state, lock_ts, end_ts, tickets) VALUES (?, ?, ?, ?, ?, ?, 0)`,
      )
        .bind(randomAddress(), pool, Math.floor(Math.random() * 1e6), state, lock, lock + 300)
        .run();
    }
    const body = (await (await call("/api/v1/modes", ON)).json()) as ModesBody;
    const next = (id: string) =>
      (body.items.find((i) => i.id === id) as unknown as { pool: { nextLockAt: number | null } })
        .pool.nextLockAt;
    expect(next(a)).toBe(t + 300);
    expect(next(b)).toBeNull();
  });

  it("GET /modes/status lists every row's status for the crank, flag or no flag", async () => {
    const a = randomAddress();
    const b = randomAddress();
    await addPool(a);
    await addPool(b);
    await addMode(a);
    await addMode(b, { status: "ended" });
    const res = await call("/api/v1/modes/status");
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: { pool: string; status: string }[] };
    expect(items).toEqual(
      expect.arrayContaining([
        { pool: a, status: "live" },
        { pool: b, status: "ended" },
      ]),
    );
  });

  it("lists live and upcoming modes, hides drafts, ended ones and rows whose pool is missing", async () => {
    const live = randomAddress();
    const soon = randomAddress();
    const draft = randomAddress();
    const over = randomAddress();
    const missing = randomAddress();
    for (const p of [live, soon, draft, over])
      await addPool(p, { off: p === live ? 2 : 0, carry: 7 });
    await addMode(live);
    await addMode(soon, { mode: "limited_time", starts_at: now() + 3600 });
    await addMode(draft, { status: "draft" });
    await addMode(over, { mode: "event", ends_at: now() - 1 });
    await addMode(missing);
    const body = (await (await call("/api/v1/modes", ON)).json()) as ModesBody;
    expect(body.items.map((i) => [i.id, i.phase])).toEqual([
      [live, "live"],
      [soon, "upcoming"],
    ]);
    expect(body.items[0]?.pool).toMatchObject({ liveCalls: 3, pot: "7" });
    expect(body.items[1]?.opensAt).toBeGreaterThan(now());
    expect((await call(`/api/v1/modes/${missing}`, ON)).status).toBe(404);
    expect((await call(`/api/v1/modes/${draft}`, ON)).status).toBe(404);
    expect((await call(`/api/v1/modes/${live}`, ON)).status).toBe(200);
  });

  it("filters by community or tournament tag, and rejects a bad tag", async () => {
    const club = randomAddress();
    const cup = randomAddress();
    for (const p of [club, cup]) await addPool(p);
    await addMode(club, { mode: "community", tag: "sol-club" });
    await addMode(cup, { mode: "tournament", tag: "cup-1" });
    resetModesCache();
    const body = (await (await call("/api/v1/modes?tag=sol-club", ON)).json()) as ModesBody;
    expect(body.items.map((i) => i.id)).toEqual([club]);
    expect((await call("/api/v1/modes?tag=<b>", ON)).status).toBe(400);
  });

  it("shows a sponsor only when an indexed PotFunded from that wallet exists", async () => {
    const pool = randomAddress();
    const sponsor = randomAddress();
    await addPool(pool);
    await addMode(pool, { mode: "sponsored", sponsor_wallet: sponsor, sponsor_name: "Acme" });
    const get = async () => {
      resetModesCache();
      return ((await (await call(`/api/v1/modes/${pool}`, ON)).json()) as { sponsor: unknown })
        .sponsor;
    };
    expect(await get()).toBeNull();
    // Somebody else funding the pot does not prove the claimed sponsor.
    await applyTransactions(env.DB, [fundTx(pool, randomAddress(), 1_000_000, 1_000_000)], "poll");
    expect(await get()).toBeNull();
    await applyTransactions(env.DB, [fundTx(pool, sponsor, 10_000_000, 11_000_000, 101)], "poll");
    expect(await get()).toEqual({ wallet: sponsor, name: "Acme", url: null, funded: "10000000" });
  });
});

describe("fund_pot in the indexer", () => {
  it("stores one PotFunded event and the new carry, and is safe to apply twice", async () => {
    const pool = randomAddress();
    await addPool(pool);
    const tx = fundTx(pool, randomAddress(), 2_000_000, 2_000_000, 50);
    await applyTransactions(env.DB, [tx], "poll");
    await applyTransactions(env.DB, [tx], "webhook");
    await applyTransactions(env.DB, [tx], "backfill", { force: true });
    const events = await env.DB.prepare(`SELECT id, type FROM chain_events WHERE pool = ?`)
      .bind(pool)
      .all();
    expect(events.results).toEqual([{ id: `${tx.signature}:1:PotFunded`, type: "PotFunded" }]);
    const row = await env.DB.prepare(`SELECT carry, carry_slot FROM pools WHERE address = ?`)
      .bind(pool)
      .first();
    expect(row).toEqual({ carry: 2_000_000, carry_slot: 50 });
    // An older funding seen later does not roll the carry back.
    await applyTransactions(env.DB, [fundTx(pool, randomAddress(), 1, 1, 40)], "backfill");
    expect(
      await env.DB.prepare(`SELECT carry FROM pools WHERE address = ?`).bind(pool).first("carry"),
    ).toBe(2_000_000);
  });
});

describe("a failed crank transaction", () => {
  it("leaves the registry row and the read model unchanged", async () => {
    const pool = randomAddress();
    await addPool(pool);
    await addMode(pool);
    const before = await env.DB.prepare(`SELECT * FROM vault_modes WHERE pool = ?`)
      .bind(pool)
      .first();
    const failed: DecodedTx = {
      signature: randomSignature(),
      slot: 200,
      blockTime: now(),
      ok: false,
      logsComplete: true,
      tokenDeltas: new Map(),
      ixs: [
        {
          ixIndex: 1,
          call: 0,
          inner: false,
          name: "open_round",
          args: { round_id: 7n, lock_ts: 0n, end_ts: 0n },
          accounts: {
            pool,
            round: randomAddress(),
            payer: randomAddress(),
            authority: randomAddress(),
          },
          events: [],
        },
      ],
    };
    await applyTransactions(env.DB, [failed], "poll");
    expect(
      await env.DB.prepare(`SELECT * FROM vault_modes WHERE pool = ?`).bind(pool).first(),
    ).toEqual(before);
    expect(
      await env.DB.prepare(`SELECT COUNT(*) AS n FROM rounds WHERE pool = ?`).bind(pool).first("n"),
    ).toBe(0);
    resetModesCache();
    const body = (await (await call("/api/v1/modes", ON)).json()) as ModesBody;
    expect(body.items.map((i) => i.id)).toEqual([pool]);
  });
});

describe("modeIndexFor + modeForPool", () => {
  it("keeps the main pool classic and tags mode pools", async () => {
    const pool = randomAddress();
    await addPool(pool);
    await addMode(pool, { status: "draft" });
    const index = await modeIndexFor(env);
    expect(modeForPool(MAIN, index)).toBe("classic");
    expect(modeForPool(pool, index)).toBe("beginner");
  });

  it("leaves the main pool's vault reads alone", async () => {
    await addPool(MAIN);
    const res = await call(`/api/v1/vaults?pool=${MAIN}`, ON);
    expect(res.status).toBe(200);
  });
});

describe("admin", () => {
  // devnet.json lists no mode pools in the repo, so tests add live entries the way a deploy would.
  const listed = MODE_POOLS as ModePoolEntry[];
  const listLive = (pool: string) =>
    listed.push({ mode: "beginner", address: pool, vault: randomAddress(), status: "live" });
  afterEach(() => {
    listed.length = 0;
  });

  const config = (pool: string) => ({ mode: "beginner", pool, title: "Starter vault" });

  it("needs a session and an admin wallet", async () => {
    expect((await call("/api/v1/admin/modes", {}, { body: config(randomAddress()) })).status).toBe(
      401,
    );
    const { cookie } = await signIn();
    expect(
      (await call("/api/v1/admin/modes", {}, { body: config(randomAddress()), cookie })).status,
    ).toBe(403);
  });

  it("creates a draft, rejects a second create of the same pool, flips status with a cap", async () => {
    const { wallet, cookie } = await signIn();
    const admin = { ADMIN_WALLETS: `${randomAddress()}, ${wallet}`, ...ON };
    const pool = randomAddress();
    const first = await call("/api/v1/admin/modes", admin, { body: config(pool), cookie });
    expect(first.status).toBe(201);
    const again = await call("/api/v1/admin/modes", admin, {
      body: { ...config(pool), mode: "sponsored" },
      cookie,
    });
    expect(again.status).toBe(409);
    expect(
      await env.DB.prepare(`SELECT mode FROM vault_modes WHERE pool = ?`).bind(pool).first("mode"),
    ).toBe("beginner");

    // devnet.json does not list it live: the crank would not run it, so the registry refuses too.
    const unlisted = await call(`/api/v1/admin/modes/${pool}/status`, admin, {
      body: { status: "live" },
      cookie,
    });
    expect(unlisted.status).toBe(409);
    expect(((await unlisted.json()) as { error: { message: string } }).error.message).toMatch(
      /devnet\.json/,
    );
    listLive(pool);
    // Not indexed yet: can't go live.
    const early = await call(`/api/v1/admin/modes/${pool}/status`, admin, {
      body: { status: "live" },
      cookie,
    });
    expect(early.status).toBe(409);
    await addPool(pool);
    for (let i = 0; i < MAX_LIVE_POOLS; i++) {
      const p = randomAddress();
      await addPool(p);
      await addMode(p);
    }
    const capped = await call(`/api/v1/admin/modes/${pool}/status`, admin, {
      body: { status: "live" },
      cookie,
    });
    expect(capped.status).toBe(409);
    await env.DB.prepare(`UPDATE vault_modes SET status = 'ended' WHERE pool != ?`)
      .bind(pool)
      .run();
    const ok = await call(`/api/v1/admin/modes/${pool}/status`, admin, {
      body: { status: "live" },
      cookie,
    });
    expect(ok.status).toBe(200);
    const listed = (await (await call("/api/v1/modes", admin)).json()) as ModesBody;
    expect(listed.items.map((i) => i.id)).toEqual([pool]);
    expect(
      (
        await call(`/api/v1/admin/modes/${randomAddress()}/status`, admin, {
          body: { status: "ended" },
          cookie,
        })
      ).status,
    ).toBe(404);
  });

  it("lets only as many flips through as there are free slots, even when they race", async () => {
    const { wallet, cookie } = await signIn();
    const admin = { ADMIN_WALLETS: wallet, ...ON };
    // Two slots are taken; three drafts race for the last one.
    for (let i = 0; i < MAX_LIVE_POOLS - 1; i++) {
      const p = randomAddress();
      await addPool(p);
      await addMode(p);
    }
    const drafts = [randomAddress(), randomAddress(), randomAddress()];
    for (const p of drafts) {
      await addPool(p);
      await addMode(p, { status: "draft" });
      listLive(p);
    }
    const results = await Promise.all(
      drafts.map((p) =>
        call(`/api/v1/admin/modes/${p}/status`, admin, { body: { status: "live" }, cookie }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const live = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM vault_modes WHERE status = 'live'`,
    ).first<{
      n: number;
    }>();
    expect(live?.n).toBe(MAX_LIVE_POOLS);
  });

  it("rejects markup and classic in the config", async () => {
    const { wallet, cookie } = await signIn();
    const admin = { ADMIN_WALLETS: wallet };
    const bad = await call("/api/v1/admin/modes", admin, {
      body: { ...config(randomAddress()), title: "<script>x</script>" },
      cookie,
    });
    expect(bad.status).toBe(400);
    const classic = await call("/api/v1/admin/modes", admin, {
      body: { ...config(randomAddress()), mode: "classic" },
      cookie,
    });
    expect(classic.status).toBe(400);
  });
});
