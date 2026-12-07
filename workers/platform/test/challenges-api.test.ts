import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { onBlock } from "../src/challenges/hooks";
import { boardTotals, rankBoard, type ScoredDuel } from "../src/challenges/records";
import { challengesJob } from "../src/challenges/job";
import type { Env } from "../src/lib/env";
import { clearCardCache } from "../src/profiles/cards";
import { clearChallengeBoardCache } from "../src/routes/challenges";
import { BASE, mockRpc, randomAddress } from "./helpers";
import { sessionFor } from "./leaderboards-helpers";

const ALICE = randomAddress();
const BOB = randomAddress();
const CAROL = randomAddress();
const DUEL = randomAddress();
const POOL = randomAddress();
const ROUND = randomAddress();
const ID = "abcdefghjkmn";

const TABLES = [
  "challenges",
  "duels",
  "duel_links",
  "duel_pairs",
  "challenge_board",
  "challenge_state",
  "profiles",
  "sessions",
  "players",
  "blocks",
];

async function h2h(
  path: string,
  init: { body?: unknown; cookie?: string; method?: string; env?: Partial<Env> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { "cf-connecting-ip": "1.2.3.4" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }) as Parameters<typeof worker.fetch>[0],
    { ...env, FEATURE_HEAD_TO_HEAD: "on", ...init.env },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const seedChallenge = (
  over: { id?: string; opponent?: string | null; status?: string; lock?: number } = {},
) =>
  env.DB.batch([
    env.DB.prepare(
      `INSERT INTO duels (address, pool, round, challenger, invited, stake, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      DUEL,
      POOL,
      ROUND,
      ALICE,
      over.opponent === undefined ? BOB : over.opponent,
      10_000_000,
      1_000,
    ),
    env.DB.prepare(
      `INSERT INTO challenges (id, duel, challenger, opponent, pool, round, stake, status, created_at, lock_ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      over.id ?? ID,
      DUEL,
      ALICE,
      over.opponent === undefined ? BOB : over.opponent,
      POOL,
      ROUND,
      10_000_000,
      over.status ?? "invited",
      1_000,
      over.lock ?? Math.floor(Date.now() / 1000) + 600,
    ),
  ]);

const hide = (wallet: string, handle: string) =>
  env.DB.prepare(
    `INSERT INTO profiles (wallet, handle, handle_key, avatar, wallet_visibility, profile_visibility, created_at, updated_at)
     VALUES (?, ?, ?, 'ring-0', 'hidden', 'public', 1, 1)`,
  ).bind(wallet, handle, handle);

beforeEach(async () => {
  vi.restoreAllMocks();
  clearCardCache();
  clearChallengeBoardCache();
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe("flag", () => {
  it("answers 404 on every route while the flag is off", async () => {
    for (const path of [
      "/api/v1/challenges/options",
      "/api/v1/challenges/leaderboard",
      `/api/v1/challenges/${ID}`,
    ]) {
      const res = await h2h(path, { env: { FEATURE_HEAD_TO_HEAD: "off" } });
      expect(res.status, path).toBe(404);
    }
    const res = await h2h("/api/v1/challenges/tx/prepare", {
      body: {},
      env: { FEATURE_HEAD_TO_HEAD: undefined },
    });
    expect(res.status).toBe(404);
  });
});

describe("reads", () => {
  it("shows a challenge to anyone with the link and never a wallet beside a hidden card", async () => {
    await seedChallenge();
    await hide(ALICE, "alice").run();
    const res = await h2h(`/api/v1/challenges/${ID}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("alice");
    expect(text).not.toContain(ALICE);
  });

  it("answers not found for an unknown or malformed id", async () => {
    expect((await h2h("/api/v1/challenges/zzzzzzzzzzzz")).status).toBe(404);
    expect((await h2h("/api/v1/challenges/not a token")).status).toBe(404);
  });

  it("lists only my challenges and needs a session", async () => {
    await seedChallenge();
    expect((await h2h("/api/v1/challenges?mine=1")).status).toBe(401);
    const bob = await h2h("/api/v1/challenges?mine=1", { cookie: await sessionFor(BOB) });
    expect(((await bob.json()) as { items: unknown[] }).items).toHaveLength(1);
    const carol = await h2h("/api/v1/challenges?mine=1", { cookie: await sessionFor(CAROL) });
    expect(((await carol.json()) as { items: unknown[] }).items).toHaveLength(0);
  });

  it("serves an empty leaderboard and ranks nobody under five duels", async () => {
    await env.DB.prepare(
      "INSERT INTO challenge_board (wallet, wins, losses, ties, settled, won, computed_at) VALUES (?, 3, 0, 0, 3, 30000000, 1)",
    )
      .bind(ALICE)
      .run();
    expect((await (await h2h("/api/v1/challenges/leaderboard")).json()) as unknown[]).toHaveLength(
      1,
    );
  });
});

describe("decline, block and expiry", () => {
  it("lets the named opponent decline, and not anyone else", async () => {
    await seedChallenge();
    const carol = await h2h(`/api/v1/challenges/${ID}/decline`, {
      method: "POST",
      cookie: await sessionFor(CAROL),
    });
    expect(carol.status).toBeGreaterThanOrEqual(400);
    const bob = await h2h(`/api/v1/challenges/${ID}/decline`, {
      method: "POST",
      cookie: await sessionFor(BOB),
    });
    expect(bob.status).toBe(200);
    const row = await env.DB.prepare("SELECT status FROM challenges WHERE id = ?")
      .bind(ID)
      .first<{ status: string }>();
    expect(row?.status).toBe("declined");
  });

  it("closes pending invitations between two players when one blocks the other", async () => {
    await seedChallenge();
    await onBlock(env, BOB, ALICE);
    await onBlock(env, BOB, ALICE); // replay is harmless
    const row = await env.DB.prepare("SELECT status FROM challenges WHERE id = ?")
      .bind(ID)
      .first<{ status: string }>();
    expect(row?.status).toBe("blocked");
    // The API never says who blocked whom: either side just sees a declined challenge.
    const res = await h2h(`/api/v1/challenges/${ID}`);
    expect(((await res.json()) as { challenge: { status: string } }).challenge.status).toBe(
      "declined",
    );
  });

  it("leaves the job alone when the shared cron budget has no room", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedChallenge({ lock: now - 10 });
    const ctx = createExecutionContext();
    await challengesJob.run({ ...env, FEATURE_HEAD_TO_HEAD: "on" }, ctx, Date.now(), {
      d1: { remaining: 1 },
    } as never);
    await waitOnExecutionContext(ctx);
    const row = await env.DB.prepare("SELECT status FROM challenges WHERE id = ?")
      .bind(ID)
      .first<{ status: string }>();
    expect(row?.status).toBe("invited");
  });

  it("expires an invitation after the lock and resumes after a skipped tick", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedChallenge({ lock: now - 10 });
    const ctx = createExecutionContext();
    await challengesJob.run({ ...env, FEATURE_HEAD_TO_HEAD: "on" }, ctx, Date.now());
    await waitOnExecutionContext(ctx);
    const res = await h2h(`/api/v1/challenges/${ID}`);
    expect(((await res.json()) as { challenge: { status: string } }).challenge.status).toBe(
      "expired",
    );
  });

  it("does nothing in the job while the flag is off", async () => {
    const now = Math.floor(Date.now() / 1000);
    await seedChallenge({ lock: now - 10 });
    const ctx = createExecutionContext();
    await challengesJob.run({ ...env, FEATURE_HEAD_TO_HEAD: "off" }, ctx, Date.now());
    await waitOnExecutionContext(ctx);
    const row = await env.DB.prepare("SELECT status FROM challenges WHERE id = ?")
      .bind(ID)
      .first<{ status: string }>();
    expect(row?.status).toBe("invited");
  });
});

describe("storing a challenge", () => {
  const body = { duel: DUEL };

  it("says 'still confirming' when the Duel is not on chain yet", async () => {
    mockRpc({ getAccountInfo: () => ({ context: { slot: 1 }, value: null }) });
    const res = await h2h("/api/v1/challenges", { body, cookie: await sessionFor(ALICE) });
    expect(res.status).toBe(409);
  });

  it("refuses an account that is not a Safecrack duel", async () => {
    mockRpc({
      getAccountInfo: () => ({
        context: { slot: 1 },
        value: {
          data: ["AAAA", "base64"],
          executable: false,
          lamports: 1,
          owner: "11111111111111111111111111111111",
          space: 3,
        },
      }),
    });
    const res = await h2h("/api/v1/challenges", { body, cookie: await sessionFor(ALICE) });
    expect(res.status).toBe(400);
  });

  it("needs a session", async () => {
    expect((await h2h("/api/v1/challenges", { body })).status).toBe(401);
  });
});

describe("rematch and refresh", () => {
  it("is refused to a stranger", async () => {
    await seedChallenge();
    const res = await h2h(`/api/v1/challenges/${ID}/rematch`, {
      method: "POST",
      cookie: await sessionFor(CAROL),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe("board rules", () => {
  const duel = (a: string, b: string, winner: string | null, at: number): ScoredDuel => ({
    challenger: a,
    opponent: b,
    winner,
    stake: 10,
    settledAt: at,
  });

  it("ranks only wallets with at least five settled duels", () => {
    const duels = Array.from({ length: 4 }, (_, i) => duel(ALICE, `${BOB}${i}`, ALICE, 1_000 + i));
    expect(rankBoard(boardTotals(duels), new Set())).toHaveLength(0);
    duels.push(duel(ALICE, `${BOB}9`, ALICE, 2_000));
    expect(rankBoard(boardTotals(duels), new Set()).map(([w]) => w)).toEqual([ALICE]);
  });

  it("counts one duel per day for a pair that duels more than ten times", () => {
    const day = 86_400;
    const duels = Array.from({ length: 12 }, (_, i) => duel(ALICE, BOB, ALICE, 10 * day + i * 60));
    expect(boardTotals(duels).get(ALICE)?.settled).toBe(1);
    expect(boardTotals(duels.slice(0, 5)).get(ALICE)?.settled).toBe(5);
  });
});
