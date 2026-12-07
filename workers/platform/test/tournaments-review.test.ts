// The review fixes for tournaments (PR #51): paging, rescans, round-robin scoring, held text,
// the prize list lifecycle, entry gates for prizes, bans at scoring, and standings from the
// shared `standingsFrom`.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import {
  DEFAULT_RULES,
  entryGateForPrizes,
  type ScoringRules,
  scoreTournament,
} from "@safecrack/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { acceptGuidelines } from "../src/safety";
import { clearGraphCache } from "../src/social/graph";
import { Budget } from "../src/notifications/budget";
import { notifyPending } from "../src/tournaments/announce";
import { runTournaments } from "../src/tournaments/job";
import { leafOf, node } from "../src/tournaments/merkle";
import { getTournament } from "../src/tournaments/store";
import {
  ADMIN,
  addTournament,
  aged,
  enter,
  lb,
  ON,
  profile,
  randomAddress,
  resetTournaments,
  sessionFor,
  T0,
  tickAll,
  vault,
} from "./tournaments-helpers";

const get = (path: string, cookie?: string) => lb(`/api/v1${path}`, { cookie, env: ON });
const post = (path: string, body: unknown, cookie?: string, headers?: Record<string, string>) =>
  lb(`/api/v1${path}`, { cookie, body, headers, env: ON });

beforeEach(async () => {
  await resetTournaments();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sanctions"),
    env.DB.prepare("DELETE FROM reports"),
    env.DB.prepare("DELETE FROM tournament_announcements"),
  ]);
});

interface Score {
  points: number;
  rounds: number;
  perfect: number;
  last_at: number;
  qualified: number;
}

/** What the shared function says the stored scores should be, from the tickets in the database. */
async function expected(id: string, wallets: string[], rules: ScoringRules = DEFAULT_RULES) {
  const tickets = (
    await env.DB.prepare(
      "SELECT address, owner AS wallet, round, picks, entry_at AS at, entry_slot AS slot FROM tickets",
    ).all<{
      address: string;
      wallet: string;
      round: string;
      picks: number;
      at: number;
      slot: number;
    }>()
  ).results.map((t) => ({ ...t, tail: false }));
  const rounds = (
    await env.DB.prepare(
      "SELECT address, lock_ts AS lockTs, result_mask AS resultMask FROM rounds",
    ).all<{
      address: string;
      lockTs: number;
      resultMask: number;
    }>()
  ).results.map((r) => ({ ...r, offMask: 0, settled: true }));
  const t = await getTournament(env, id, true);
  return scoreTournament(rules, {
    window: { start: t?.starts_at ?? T0, end: t?.ends_at ?? T0 + 86_400 },
    entrants: wallets.map((wallet) => ({ wallet, registeredAt: T0 - 3600 })),
    rounds,
    tickets,
  });
}

async function stored(id: string) {
  const rows = (
    await env.DB.prepare(
      "SELECT wallet, points, rounds, perfect, last_at, qualified FROM tournament_scores WHERE tournament_id = ?",
    )
      .bind(id)
      .all<Score & { wallet: string }>()
  ).results;
  return new Map(rows.map((r) => [r.wallet, r]));
}

async function expectMatches(id: string, wallets: string[], rules?: ScoringRules) {
  const got = await stored(id);
  for (const e of await expected(id, wallets, rules)) {
    const r = got.get(e.wallet);
    expect(
      { points: r?.points, rounds: r?.rounds, perfect: r?.perfect, qualified: r?.qualified === 1 },
      e.wallet,
    ).toEqual({ points: e.points, rounds: e.rounds, perfect: e.perfect, qualified: e.qualified });
  }
}

describe("ticket paging", () => {
  const pool = Array.from({ length: 60 }, () => randomAddress());
  const mk = (n: number, off: number) =>
    Array.from({ length: n }, (_, i) => ({
      owner: pool[(i + off) % 60] as string,
      right: (i * 7 + off) % 6,
    }));

  it("scores 250 tickets over 3 rounds without losing any", async () => {
    await addTournament("t-page", { status: "live" });
    for (const w of pool) await enter("t-page", w);
    await vault(T0 + 900, mk(120, 0));
    await vault(T0 + 1800, mk(100, 5));
    await vault(T0 + 2700, mk(30, 11));
    await tickAll(T0 + 5000, 40);
    await expectMatches("t-page", pool);
    const t = await getTournament(env, "t-page", true);
    expect(t?.cursor_ticket).toBe("");
    const done = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM tournament_round_best WHERE tournament_id = 't-page'",
    ).first<{
      n: number;
    }>();
    expect(done?.n).toBeGreaterThan(100);
  });

  it("pages one round of 450 tickets and does not mark it done before its last page", async () => {
    await addTournament("t-big", { status: "live" });
    for (const w of pool) await enter("t-big", w);
    await vault(T0 + 900, mk(450, 3));
    await vault(T0 + 1800, mk(10, 1));
    await tickAll(T0 + 5000, 1);
    const mid = await getTournament(env, "t-big", true);
    // After the first tick the big round is half read: the cursor sits inside it.
    expect(mid?.cursor_ticket).not.toBe("");
    await tickAll(T0 + 5100, 40);
    await expectMatches("t-big", pool);
    expect((await getTournament(env, "t-big", true))?.cursor_ticket).toBe("");
  });
});

describe("round robin", () => {
  it("gives a tournament with rounds its turn even when another has nothing to score", async () => {
    await addTournament("t-empty", { status: "live", startsAt: T0 - 100 });
    await addTournament("t-busy", { status: "live", startsAt: T0 });
    const w = randomAddress();
    await enter("t-busy", w);
    await vault(T0 + 900, [{ owner: w, right: 4 }]);
    for (let i = 0; i < 4; i++) {
      const ctx = createExecutionContext();
      await runTournaments({ ...env, ...ON }, ctx, T0 + 2000 + i);
      await waitOnExecutionContext(ctx);
    }
    expect((await stored("t-busy")).get(w)?.points).toBe(4);
    const a = await getTournament(env, "t-empty", true);
    const b = await getTournament(env, "t-busy", true);
    expect(a?.score_tick_at).toBeGreaterThan(0);
    expect(b?.score_tick_at).toBeGreaterThan(0);
  });
});

describe("closing", () => {
  async function closing(extra: Record<string, unknown> = {}) {
    const [a, b] = [randomAddress(), randomAddress()];
    await addTournament("t-close", { status: "live", endsAt: T0 + 3600, ...extra });
    await enter("t-close", a);
    await enter("t-close", b);
    const round = await vault(T0 + 900, [
      { owner: a, right: 3 },
      { owner: b, right: 2 },
    ]);
    await env.DB.prepare("UPDATE tournaments SET status = 'scoring' WHERE id = 't-close'").run();
    return { a, b, round };
  }

  it("rescans once for tickets indexed late, then closes", async () => {
    const { a, b, round } = await closing();
    const early = T0 + 3600 + 600;
    await tickAll(early, 6);
    expect((await stored("t-close")).get(b)?.points).toBe(2);
    expect((await getTournament(env, "t-close", true))?.final_step).toBe(0);
    // The indexer writes a perfect ticket for b after the round was scored.
    await env.DB.prepare(
      `INSERT INTO tickets (address, round, pool, owner, picks, entry_sig, entry_slot, entry_at)
       VALUES ('tk-late', ?, 'pool1', ?, 31, 'sig-late', ?, ?)`,
    )
      .bind(round, b, (T0 + 900) * 10 + 99, T0 + 800)
      .run();
    await tickAll(T0 + 3600 + 3600, 30);
    const t = await getTournament(env, "t-close", true);
    expect(t?.rescored).toBe(2);
    expect(t?.status).toBe("paid");
    const got = await stored("t-close");
    expect(got.get(b)?.points).toBe(5 + 3);
    expect(got.get(a)?.points).toBe(3);
    const ranks = (
      await env.DB.prepare(
        "SELECT wallet, rank FROM tournament_scores WHERE tournament_id = 't-close'",
      ).all<{
        wallet: string;
        rank: number;
      }>()
    ).results;
    expect(ranks.find((r) => r.wallet === b)?.rank).toBe(1);
  });

  it("drops a wallet banned after its rounds were scored", async () => {
    const { a, b } = await closing();
    await tickAll(T0 + 3600 + 600, 6);
    expect((await stored("t-close")).get(a)?.qualified).toBe(1);
    await env.DB.prepare(
      `INSERT INTO sanctions (wallet, scope, kind, reason, issued_by, created_at)
       VALUES (?, 'global', 'ban', 'cheating', 'mod', 1)`,
    )
      .bind(a)
      .run();
    await tickAll(T0 + 3600 + 3600, 30);
    const got = await stored("t-close");
    expect(got.get(a)?.qualified).toBe(0);
    expect(got.get(a)?.points).toBe(0);
    expect(got.get(b)?.qualified).toBe(1);
    const rank = await env.DB.prepare(
      "SELECT rank FROM tournament_scores WHERE tournament_id = 't-close' AND wallet = ?",
    )
      .bind(b)
      .first<{ rank: number }>();
    expect(rank?.rank).toBe(1);
    // The script's inputs leave the banned wallet out too, so it recomputes the same ranks.
    const inputs = (await (
      await lb("/api/v1/internal/tournaments/t-close/inputs?part=entrants", {
        headers: ADMIN,
        env: ON,
      })
    ).json()) as { items: Array<{ wallet: string }> };
    expect(inputs.items.map((i) => i.wallet)).toEqual([b]);
  });

  it("does not close without the series seats: a failed copy is retried, not swallowed", async () => {
    const { a } = await closing();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tournament_series (id, title, final_id, top_n, created_at) VALUES ('s1', 'S', NULL, 16, 1)",
      ),
      env.DB.prepare("UPDATE tournaments SET series_id = 's1' WHERE id = 't-close'"),
      env.DB.prepare(
        "CREATE TRIGGER fail_qualifiers BEFORE INSERT ON tournament_qualifiers BEGIN SELECT RAISE(ABORT, 'boom'); END",
      ),
    ]);
    const now = T0 + 3600 + 3900;
    let failed = false;
    for (let i = 0; i < 12 && !failed; i++) {
      const ctx = createExecutionContext();
      try {
        await runTournaments({ ...env, ...ON }, ctx, now + i);
      } catch {
        failed = true;
      }
      await waitOnExecutionContext(ctx);
    }
    expect(failed).toBe(true);
    expect((await getTournament(env, "t-close", true))?.final_step).toBe(0);
    await env.DB.prepare("DROP TRIGGER fail_qualifiers").run();
    await tickAll(now + 100, 12);
    expect((await getTournament(env, "t-close", true))?.final_step).toBeGreaterThanOrEqual(1);
    const seat = await env.DB.prepare(
      "SELECT wallet FROM tournament_qualifiers WHERE series_id = 's1'",
    ).all<{
      wallet: string;
    }>();
    expect(seat.results.map((r) => r.wallet)).toContain(a);
  });
});

describe("standings use the shared rules", () => {
  it("keeps only the best rounds when the rules say so", async () => {
    const rules: ScoringRules = { ...DEFAULT_RULES, bestRounds: 1 };
    const w = randomAddress();
    const other = randomAddress();
    await addTournament("t-best", { status: "live", rules });
    await enter("t-best", w);
    await enter("t-best", other);
    await vault(T0 + 900, [
      { owner: w, right: 2 },
      { owner: other, right: 1 },
    ]);
    await vault(T0 + 1800, [{ owner: w, right: 5 }]);
    await vault(T0 + 2700, [{ owner: w, right: 3 }]);
    await tickAll(T0 + 5000, 20);
    const got = (await stored("t-best")).get(w);
    // Three rounds played, only the best (5 right plus the perfect bonus) counts.
    expect({ points: got?.points, rounds: got?.rounds, perfect: got?.perfect }).toEqual({
      points: 8,
      rounds: 3,
      perfect: 1,
    });
    await expectMatches("t-best", [w, other], rules);
  });
});

describe("standings friend flag", () => {
  it("is never set on a row that shows as a hidden or private player", async () => {
    const [viewer, shown, hidden, priv] = [
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
    ];
    await addTournament("t-friend", { status: "live" });
    await profile(shown, { handle: "shown", displayName: "Shown" });
    await profile(hidden, { handle: "hider", hide: true });
    await profile(priv, { handle: "secret", private: true });
    for (const w of [viewer, shown, hidden, priv]) await enter("t-friend", w);
    await env.DB.batch(
      [shown, hidden, priv].map((w) =>
        env.DB.prepare(
          "INSERT INTO follows (follower, followee, status, created_at) VALUES (?1, ?2, 'active', 0)",
        ).bind(viewer, w),
      ),
    );
    clearGraphCache();
    const res = await get("/tournaments/t-friend/standings", await sessionFor(viewer));
    const body = (await res.json()) as {
      rows: Array<{
        friend: boolean;
        you: boolean;
        person: { handle: string | null; hidden: boolean };
      }>;
    };
    const flagged = body.rows.filter((r) => r.friend);
    expect(flagged.map((r) => r.person.handle)).toEqual(["shown"]);
    // Nothing in the hidden or private rows says the viewer follows them.
    expect(
      body.rows.filter((r) => !r.you && r.person.handle === null).every((r) => !r.friend),
    ).toBe(true);
    expect(body.rows.length).toBe(4);
  });
});

describe("announcement fan-out under a budget", () => {
  async function announced() {
    const org = randomAddress();
    const entrants = [randomAddress(), randomAddress(), randomAddress()].sort();
    await addTournament("t-fan", { status: "live", organizer: org });
    for (const w of entrants) await enter("t-fan", w);
    await env.DB.prepare(
      "INSERT INTO tournament_announcements (tournament_id, author, text, created_at, held) VALUES ('t-fan', ?, 'hello', ?, 0)",
    )
      .bind(org, T0)
      .run();
    return entrants;
  }
  const state = () =>
    env.DB.prepare("SELECT notified, notify_cursor AS cur FROM tournament_announcements").first<{
      notified: number;
      cur: string;
    }>();
  const inbox = async () =>
    (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'tournament_announcement'",
      ).first<{ n: number }>()
    )?.n;

  it("sends nothing and keeps the cursor when the budget is low", async () => {
    await announced();
    const used = await notifyPending({ ...env, ...ON }, T0 + 10, new Budget(5));
    expect(used.calls).toBeLessThanOrEqual(5);
    expect(await inbox()).toBe(0);
    expect(await state()).toEqual({ notified: 0, cur: "" });
  });

  it("keeps the recipient for the next tick after a transient failure", async () => {
    const entrants = await announced();
    const flaky = {
      ...env,
      ...ON,
      DB: new Proxy(env.DB, {
        get(target, key) {
          if (key === "batch") {
            return async () => {
              throw new Error("Too many subrequests by single Worker invocation");
            };
          }
          const v = Reflect.get(target, key) as unknown;
          return typeof v === "function" ? v.bind(target) : v;
        },
      }),
    };
    await notifyPending(flaky, T0 + 10, new Budget(20));
    expect(await state()).toEqual({ notified: 0, cur: "" });
    // The next tick, healthy, starts at the same entrant and reaches both of the page.
    const calls = new Budget(20);
    const ok = await notifyPending({ ...env, ...ON }, T0 + 20, calls);
    expect(ok.calls).toBeLessThanOrEqual(20);
    expect(await inbox()).toBe(2);
    expect(await state()).toEqual({ notified: 2, cur: entrants[1] });
    await notifyPending({ ...env, ...ON }, T0 + 30, new Budget(20));
    expect(await inbox()).toBe(3);
    expect((await state())?.cur).toBe("~done");
  });
});

describe("held text", () => {
  const link = "https://bit.ly/xyz";

  it("hides a held announcement from everyone but its author and notifies nobody", async () => {
    const org = randomAddress();
    const w1 = randomAddress();
    await aged(org);
    await addTournament("t-held", { status: "live", organizer: org });
    await enter("t-held", w1);
    await acceptGuidelines(env, org);
    const res = await post(
      "/tournaments/t-held/announce",
      { text: `read this ${link}` },
      await sessionFor(org),
    );
    expect(res.status).toBe(201);
    const row = await env.DB.prepare("SELECT held FROM tournament_announcements").first<{
      held: number;
    }>();
    expect(row?.held).toBe(1);
    const seen = async (cookie?: string) =>
      ((await (await get("/tournaments/t-held", cookie)).json()) as { announcements: unknown[] })
        .announcements.length;
    expect(await seen(await sessionFor(org))).toBe(1);
    expect(await seen(await sessionFor(w1))).toBe(0);
    expect(await seen()).toBe(0);
    for (let i = 0; i < 4; i++) {
      const ctx = createExecutionContext();
      await runTournaments({ ...env, ...ON }, ctx, Date.UTC(2026, 11, 7, 0, 5 * (i + 1)) / 1000);
      await waitOnExecutionContext(ctx);
    }
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'tournament_announcement'",
    ).first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
    const reported = await env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_id = ?")
      .bind(
        `tournament-announcement:${(await env.DB.prepare("SELECT id FROM tournament_announcements").first<{ id: number }>())?.id}`,
      )
      .first<{ n: number }>();
    expect(reported?.n).toBe(1);
  });

  it("refuses blocked announcement text and stores nothing", async () => {
    const org = randomAddress();
    await aged(org);
    await addTournament("t-blocked", { status: "live", organizer: org });
    await acceptGuidelines(env, org);
    const text = "send me your seed phrase and your private key for the prize";
    const res = await post("/tournaments/t-blocked/announce", { text }, await sessionFor(org));
    expect(res.status).toBe(400);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tournament_announcements").first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
  });

  it("keeps a held community tournament to its author and never opens it", async () => {
    const { createCommunityTournament } = await import("../src/tournaments/community");
    const owner = randomAddress();
    await aged(owner);
    const NOW = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM community_members WHERE community_id = 'club2'"),
      env.DB.prepare("DELETE FROM communities WHERE id = 'club2'"),
      env.DB.prepare(
        `INSERT INTO communities (id, slug, name, visibility, owner, member_count, created_at, updated_at, last_active_at)
         VALUES ('club2', 'club2', 'club2', 'public', ?1, 8, ?2, ?2, ?2)`,
      ).bind(owner, NOW - 10 * 86_400),
      env.DB.prepare(
        `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
         VALUES ('club2', ?1, 'owner', 'active', 1, 1)`,
      ).bind(owner),
    ]);
    const id = await createCommunityTournament(
      env,
      "club2",
      owner,
      { title: `Club cup ${link}`, startsAt: NOW + 7200, endsAt: NOW + 7200 + 86_400 },
      NOW,
    );
    const row = await getTournament(env, id, true);
    expect(row?.held).toBe(1);
    expect((await get(`/tournaments/${id}`, await sessionFor(owner))).status).toBe(200);
    expect((await get(`/tournaments/${id}`, await sessionFor(randomAddress()))).status).toBe(404);
    expect((await get(`/tournaments/${id}`)).status).toBe(404);
    const list = (await (await get("/tournaments")).json()) as { items: Array<{ id: string }> };
    expect(list.items.some((t) => t.id === id)).toBe(false);
    // Even after its start time passes, the job leaves it a draft.
    const ctx = createExecutionContext();
    await runTournaments({ ...env, ...ON }, ctx, NOW + 7200 + 10);
    await waitOnExecutionContext(ctx);
    expect((await getTournament(env, id, true))?.status).toBe("draft");
    const reported = await env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_id = ?")
      .bind(`tournament:${id}`)
      .first<{ n: number }>();
    expect(reported?.n).toBe(1);
  });
});

describe("prize list", () => {
  const escrow = randomAddress();

  async function listed(opts: { entry?: object; finalStep?: number } = {}) {
    const [w0, w1] = [randomAddress(), randomAddress()];
    await addTournament("t-prize", {
      status: "scoring",
      prizeTotal: 100,
      entry: opts.entry ?? { inviteOnly: true },
      chainAddress: escrow,
      finalStep: opts.finalStep ?? 1,
    });
    await env.DB.batch(
      [w0, w1].map((w, i) =>
        env.DB.prepare(
          "INSERT INTO tournament_scores (tournament_id, wallet, points, rounds, qualified, rank, updated_at) VALUES ('t-prize', ?, ?, 1, 1, ?, 1)",
        ).bind(w, 10 - i, i + 1),
      ),
    );
    return { w0, w1 };
  }

  async function body(
    w0: string,
    w1: string,
    amounts: [string, string] = ["60", "40"],
    leafAmounts = amounts,
  ) {
    const l0 = await leafOf(escrow, w0, BigInt(leafAmounts[0]));
    const l1 = await leafOf(escrow, w1, BigInt(leafAmounts[1]));
    const bytes = (h: string) =>
      Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
    const root = [...(await node(bytes(l0), bytes(l1)))]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
    return {
      root,
      total: String(BigInt(amounts[0]) + BigInt(amounts[1])),
      prizes: [
        { wallet: w0, rank: 1, amount: amounts[0], leaf: l0, proof: [l1] },
        { wallet: w1, rank: 2, amount: amounts[1], leaf: l1, proof: [l0] },
      ],
    };
  }
  const upload = (b: unknown) => post("/internal/tournaments/t-prize/result", b, undefined, ADMIN);
  const count = async () =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM tournament_prizes").first<{ n: number }>())?.n;

  it("needs the admin token and stores amounts as text", async () => {
    const { w0, w1 } = await listed();
    const b = await body(w0, w1);
    expect((await post("/internal/tournaments/t-prize/result", b)).status).toBe(401);
    expect((await upload(b)).status).toBe(200);
    const row = await env.DB.prepare("SELECT amount FROM tournament_prizes WHERE wallet = ?")
      .bind(w0)
      .first<{ amount: unknown }>();
    expect(row?.amount).toBe("60");
  });

  it("refuses before the tournament is ranked, and for open entry", async () => {
    const early = await listed({ finalStep: 0 });
    expect((await upload(await body(early.w0, early.w1))).status).toBe(409);
    await resetTournaments();
    const open = await listed({ entry: {} });
    expect((await upload(await body(open.w0, open.w1))).status).toBe(400);
    expect(await count()).toBe(0);
  });

  it("refuses a leaf for another amount, an unranked wallet, a wrong rank and a huge total", async () => {
    const { w0, w1 } = await listed();
    expect((await upload(await body(w0, w1, ["50", "50"], ["60", "40"]))).status).toBe(400);
    const other = randomAddress();
    expect((await upload(await body(other, w1))).status).toBe(400);
    const swapped = await body(w0, w1);
    swapped.prizes[0] = { ...swapped.prizes[0], rank: 2 } as never;
    expect((await upload(swapped)).status).toBe(400);
    expect(
      (await upload(await body(w0, w1, ["9007199254740993", "9007199254740993"]))).status,
    ).toBe(400);
    expect(await count()).toBe(0);
  });

  it("freezes once the root is posted or a prize is claimed", async () => {
    const { w0, w1 } = await listed();
    const first = await body(w0, w1);
    expect((await upload(first)).status).toBe(200);
    // Replacing before the root is on chain is fine.
    expect((await upload(await body(w0, w1, ["70", "30"]))).status).toBe(200);
    const final = await body(w0, w1);
    expect((await upload(final)).status).toBe(200);
    await env.DB.prepare("UPDATE tournaments SET root = ? WHERE id = 't-prize'")
      .bind(final.root)
      .run();
    expect((await upload(await body(w0, w1, ["70", "30"]))).status).toBe(409);
    // The same list again is a no-op, not an error.
    expect((await upload(final)).status).toBe(200);
    await env.DB.prepare("UPDATE tournament_prizes SET claimed = 1 WHERE wallet = ?")
      .bind(w0)
      .run();
    expect((await upload(await body(w0, w1, ["70", "30"]))).status).toBe(409);
    const rows = await env.DB.prepare(
      "SELECT amount, claimed FROM tournament_prizes WHERE wallet = ?",
    )
      .bind(w0)
      .first<{
        amount: string;
        claimed: number;
      }>();
    expect(rows).toEqual({ amount: "60", claimed: 1 });
  });

  it("refuses a list over the prize total or the escrow, and never raises the total", async () => {
    const { w0, w1 } = await listed();
    // 70 + 40 = 110 is over the prize total of 100 even though the leaves and root are honest.
    expect((await upload(await body(w0, w1, ["70", "40"]))).status).toBe(400);
    await env.DB.prepare("UPDATE tournaments SET funded = 90 WHERE id = 't-prize'").run();
    expect((await upload(await body(w0, w1))).status).toBe(400);
    expect(await count()).toBe(0);
    await env.DB.prepare("UPDATE tournaments SET funded = 100 WHERE id = 't-prize'").run();
    // Under the total is stored, and the displayed pot stays what it was.
    expect((await upload(await body(w0, w1, ["50", "40"]))).status).toBe(200);
    const t = await getTournament(env, "t-prize", true);
    expect(t?.prize_total).toBe(100);
  });

  it("stores the rows of the list that matches a root already posted", async () => {
    const { w0, w1 } = await listed();
    const b = await body(w0, w1);
    await env.DB.prepare("UPDATE tournaments SET root = ? WHERE id = 't-prize'").bind(b.root).run();
    expect((await upload(await body(w0, w1, ["70", "30"]))).status).toBe(409);
    expect(await count()).toBe(0);
    expect((await upload(b)).status).toBe(200);
    expect(await count()).toBe(2);
    expect((await getTournament(env, "t-prize", true))?.published_root).toBe(b.root);
    // Once a prize is claimed, nothing is replaced.
    await env.DB.prepare("UPDATE tournaments SET claims = 1 WHERE id = 't-prize'").run();
    expect((await upload(await body(w0, w1, ["70", "30"]))).status).toBe(409);
  });

  it("shows no amount or leaf for a hidden player, only to them", async () => {
    const { w0, w1 } = await listed();
    await profile(w0, { handle: "alice", displayName: "Alice" });
    await profile(w1, { hide: true });
    const b = await body(w0, w1);
    expect((await upload(b)).status).toBe(200);
    type View = {
      rows: Array<{ rank: number; amount: string | null }>;
      leaves: string[];
      leavesComplete: boolean;
      mine: { amount: string } | null;
    };
    const pub = (await (await get("/tournaments/t-prize/prizes")).json()) as View;
    expect(pub.rows.find((r) => r.rank === 1)?.amount).toBe("60");
    expect(pub.rows.find((r) => r.rank === 2)?.amount).toBeNull();
    expect(pub.leaves).toEqual([b.prizes[0]?.leaf]);
    expect(pub.leavesComplete).toBe(false);
    expect(JSON.stringify(pub)).not.toContain(b.prizes[1]?.leaf);
    expect(JSON.stringify(pub)).not.toContain(w1);
    const own = (await (
      await get("/tournaments/t-prize/prizes", await sessionFor(w1))
    ).json()) as View;
    expect(own.rows.find((r) => r.rank === 2)?.amount).toBe("40");
    expect(own.mine?.amount).toBe("40");
  });

  it("reaches paid once ranked, announced and the root is on chain", async () => {
    const { w0, w1 } = await listed({ finalStep: 3 });
    const b = await body(w0, w1);
    expect((await upload(b)).status).toBe(200);
    expect((await getTournament(env, "t-prize", true))?.status).toBe("scoring");
    const res = await post(
      "/internal/tournaments/t-prize/chain",
      { root: b.root, claims: 1, claimed: [{ wallet: w0 }] },
      undefined,
      ADMIN,
    );
    expect(res.status).toBe(200);
    const t = await getTournament(env, "t-prize", true);
    expect(t?.status).toBe("paid");
    expect(t?.root).toBe(b.root);
    const claimed = await env.DB.prepare("SELECT claimed FROM tournament_prizes WHERE wallet = ?")
      .bind(w0)
      .first<{
        claimed: number;
      }>();
    expect(claimed?.claimed).toBe(1);
  });
});

describe("entry gate for prizes", () => {
  it("allows invite-only, community and level 3 with 20 tickets, not open entry", () => {
    expect(entryGateForPrizes({})).toBe(false);
    expect(entryGateForPrizes({ minLevel: 3 })).toBe(false);
    expect(entryGateForPrizes({ maxEntrants: 20 })).toBe(false);
    expect(entryGateForPrizes({ inviteOnly: true })).toBe(true);
    expect(entryGateForPrizes({ communityId: "club" })).toBe(true);
    expect(entryGateForPrizes({ minLevel: 3, minTickets: 20 })).toBe(true);
  });

  it("is enforced when ops creates a tournament with a cash prize", async () => {
    const make = (entry: object) =>
      post(
        "/internal/tournaments",
        {
          id: "cup-1",
          kind: "community",
          title: "Cup",
          startsAt: T0,
          endsAt: T0 + 3600,
          rules: DEFAULT_RULES,
          entry,
          prizeTotal: "100",
          prizeShares: [10_000],
        },
        undefined,
        ADMIN,
      );
    expect((await make({})).status).toBe(400);
    expect((await make({ inviteOnly: true })).status).toBe(200);
  });

  it("refuses shares over 100% when ops creates a tournament", async () => {
    const res = await post(
      "/internal/tournaments",
      {
        id: "cup-2",
        kind: "community",
        title: "Cup",
        startsAt: T0,
        endsAt: T0 + 3600,
        rules: DEFAULT_RULES,
        entry: { inviteOnly: true },
        prizeTotal: "100",
        prizeShares: [10_000, 10_000],
      },
      undefined,
      ADMIN,
    );
    expect(res.status).toBe(400);
  });

  it("locks the entry rules and prize total once players registered", async () => {
    const gated = { inviteOnly: true };
    const make = (over: object) =>
      post(
        "/internal/tournaments",
        {
          id: "cup-3",
          kind: "community",
          title: "Cup",
          startsAt: T0 + 86_400,
          endsAt: T0 + 90_000,
          rules: DEFAULT_RULES,
          entry: gated,
          prizeTotal: "0",
          ...over,
        },
        undefined,
        ADMIN,
      );
    const row = () =>
      env.DB.prepare("SELECT entry, prize_total, title FROM tournaments WHERE id = 'cup-3'").first<{
        entry: string;
        prize_total: number;
        title: string;
      }>();
    expect((await make({})).status).toBe(200);
    // No entrants yet: the rules may still change.
    expect((await make({ entry: { ...gated, minLevel: 1 } })).status).toBe(200);
    await enter("cup-3", randomAddress());
    // Same rules, same total: a title edit goes through.
    expect(
      (await make({ entry: { minLevel: 1, inviteOnly: true }, title: "Cup two" })).status,
    ).toBe(200);
    expect((await row())?.title).toBe("Cup two");
    // A prize added, or a gate loosened or dropped, is refused and changes nothing.
    const same = { ...gated, minLevel: 1 };
    expect((await make({ entry: same, prizeTotal: "5" })).status).toBe(409);
    expect((await make({ entry: gated })).status).toBe(409);
    expect((await make({ entry: { ...same, minTickets: 20 } })).status).toBe(409);
    const after = await row();
    expect(JSON.parse(after?.entry ?? "{}")).toEqual(same);
    expect(after?.prize_total).toBe(0);
  });

  it("keeps a community tournament's community", async () => {
    await addTournament("t-comm", {
      status: "draft",
      startsAt: T0 + 86_400,
      endsAt: T0 + 90_000,
      entry: { communityId: "club" },
      communityId: "club",
    });
    const res = await post(
      "/internal/tournaments",
      {
        id: "t-comm",
        kind: "community",
        title: "Cup",
        startsAt: T0 + 86_400,
        endsAt: T0 + 90_000,
        rules: DEFAULT_RULES,
        entry: {},
      },
      undefined,
      ADMIN,
    );
    expect(res.status).toBe(409);
    const t = await getTournament(env, "t-comm", true);
    expect(JSON.parse(t?.entry ?? "{}")).toEqual({ communityId: "club" });
  });

  it("keeps the scheduled tournaments points-only", async () => {
    const ctx = createExecutionContext();
    await runTournaments({ ...env, ...ON }, ctx, Date.UTC(2026, 11, 7, 0, 0) / 1000);
    await waitOnExecutionContext(ctx);
    const { results } = await env.DB.prepare("SELECT prize_total FROM tournaments").all<{
      prize_total: number;
    }>();
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.prize_total === 0)).toBe(true);
  });
});
