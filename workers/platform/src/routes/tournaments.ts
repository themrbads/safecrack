// Owned by workstream: tournaments. /api/v1/tournaments/*, POST /communities/:slug/tournaments and
// the ops-only /internal/tournaments/*. Flag: anything but FEATURE_TOURNAMENTS=on makes every route
// here a 404. Reads take an optional session; writes need one. No response carries a wallet next to
// a profile card (the standings and prize lists go through getProfileCards).
import {
  announceBodySchema,
  createCommunityTournamentSchema,
  entryGateForPrizes,
  entryRulesSchema,
  prizeSharesSchema,
  registerBodySchema,
  scoringRulesSchema,
  TOURNAMENT_ID_RE,
  TOURNAMENT_LIMITS,
  tournamentId,
} from "@safecrack/shared";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { communityAccess } from "../communities/policy";
import { isAdminWallet, communityBySlug, notAvailable } from "../communities/store";
import { walletForHandle } from "../communities/deps";
import { viewerOf } from "../communities/viewer";
import type { AppBindings, Env } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { notify } from "../notifications/notify";
import { canInteract } from "../safety";
import { createAnnouncement, listAnnouncements } from "../tournaments/announce";
import { createCommunityTournament } from "../tournaments/community";
import { register, youFor } from "../tournaments/entry";
import { acceptResult, prizesView, resultBodySchema } from "../tournaments/prizes";
import { bannedSql } from "../tournaments/scoring";
import { standingsPage } from "../tournaments/standings";
import {
  COLUMNS,
  enabled,
  getTournament,
  listTournaments,
  clearTournamentCache,
  type TournamentRow,
  toView,
} from "../tournaments/store";

export const tournaments = new Hono<AppBindings>();
type C = Context<AppBindings>;

const flag: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!enabled(c.env)) throw new ApiException("not_found", "Route not found");
  await next();
};
tournaments.use("/tournaments", flag);
tournaments.use("/tournaments/*", flag);
tournaments.use("/internal/tournaments", flag);
tournaments.use("/internal/tournaments/*", flag);
tournaments.use("/communities/:slug/tournaments", flag);

const me = (c: C) => c.get("wallet") as string;
const nowSecs = () => Math.floor(Date.now() / 1000);

const doc = (
  method: "get" | "post",
  path: string,
  summary: string,
  extra: { body?: z.ZodType; query?: z.ZodObject; auth?: boolean } = {},
) => describeRoute({ method, path: `/api/v1${path}`, summary, tags: ["tournaments"], ...extra });

/** Organizer, site admin, or the hosting community's owner and admins. */
async function canManage(env: Env, t: TournamentRow, wallet: string | null): Promise<boolean> {
  if (!wallet) return false;
  if (isAdminWallet(env, wallet) || t.organizer === wallet) return true;
  if (!t.community_id) return false;
  const role = (await communityAccess(env, t.community_id, wallet)).role;
  return role === "owner" || role === "admin";
}

/** The row, or the 404 an unknown id gets. Drafts exist only for the people who run them. */
async function load(c: C, viewer: string | null): Promise<TournamentRow> {
  const t = await getTournament(c.env, c.req.param("id") ?? "");
  if (!t) throw new ApiException("not_found", "No such tournament");
  if (t.status === "draft" && !(await canManage(c.env, t, viewer))) {
    throw new ApiException("not_found", "No such tournament");
  }
  // Text held by the content check: its author and the site admins only, every route.
  if (t.held === 1 && !(viewer && (viewer === t.organizer || isAdminWallet(c.env, viewer)))) {
    throw new ApiException("not_found", "No such tournament");
  }
  return t;
}

// ---------- reads ----------

doc("get", "/tournaments", "Open, live and recent tournaments");
tournaments.get("/tournaments", async (c) => {
  const rows = await listTournaments(c.env);
  c.header("cache-control", "public, max-age=30");
  return c.json({ items: rows.map(toView), now: nowSecs() });
});

doc("get", "/tournaments/mine", "Tournaments you joined or run", { auth: true });
tournaments.get("/tournaments/mine", requireSession, async (c) => {
  const wallet = me(c);
  const { results } = await c.env.DB.prepare(
    `SELECT ${COLUMNS} FROM tournaments
      WHERE id IN (SELECT tournament_id FROM tournament_entries WHERE wallet = ?1)
         OR organizer = ?1
      ORDER BY starts_at DESC LIMIT 100`,
  )
    .bind(wallet)
    .all<TournamentRow>();
  c.header("cache-control", "private, no-store");
  return c.json({ items: results.map(toView), now: nowSecs() });
});

doc("get", "/tournaments/{id}", "One tournament, your entry state and the latest announcements");
tournaments.get("/tournaments/:id", async (c) => {
  const viewer = await viewerOf(c);
  const t = await load(c, viewer);
  const now = nowSecs();
  const view = toView(t);
  const [you, announcements] = await Promise.all([
    youFor(c.env, t, view, viewer, now),
    listAnnouncements(c.env, t.id, 5, viewer),
  ]);
  c.header("cache-control", viewer ? "private, no-store" : "public, max-age=15");
  return c.json({
    tournament: view,
    you,
    announcements,
    manage: await canManage(c.env, t, viewer),
    now,
  });
});

const zCursor = z.object({ cursor: z.string().max(12).optional() });

doc("get", "/tournaments/{id}/standings", "Standings, 50 a page, your row pinned", {
  query: zCursor,
});
tournaments.get("/tournaments/:id/standings", queryParams(zCursor), async (c) => {
  const viewer = await viewerOf(c);
  const t = await load(c, viewer);
  const page = await standingsPage(c.env, t, viewer, c.req.valid("query").cursor);
  c.header("cache-control", viewer ? "private, max-age=10" : "public, max-age=10");
  return c.json(page);
});

doc("get", "/tournaments/{id}/prizes", "Prize list, Merkle root and your proof");
tournaments.get("/tournaments/:id/prizes", async (c) => {
  const viewer = await viewerOf(c);
  const t = await load(c, viewer);
  c.header("cache-control", viewer ? "private, no-store" : "public, max-age=30");
  return c.json(await prizesView(c.env, t, viewer));
});

doc("get", "/tournaments/{id}/me", "Your points, round by round", { auth: true });
tournaments.get("/tournaments/:id/me", requireSession, async (c) => {
  const t = await load(c, me(c));
  const [score, rounds] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT points, rounds, perfect, qualified, rank FROM tournament_scores
        WHERE tournament_id = ?1 AND wallet = ?2`,
    ).bind(t.id, me(c)),
    c.env.DB.prepare(
      `SELECT round, ticket, correct, perfect, points, at FROM tournament_round_best
        WHERE tournament_id = ?1 AND wallet = ?2 ORDER BY at DESC LIMIT 200`,
    ).bind(t.id, me(c)),
  ]);
  const s = score?.results[0] as
    | { points: number; rounds: number; perfect: number; qualified: number; rank: number }
    | undefined;
  c.header("cache-control", "private, no-store");
  return c.json({
    points: s?.points ?? 0,
    rounds: s?.rounds ?? 0,
    perfect: s?.perfect ?? 0,
    qualified: s?.qualified === 1,
    rank: s?.rank ? s.rank : null,
    history: (rounds?.results ?? []).map((r) => ({
      ...(r as object),
      perfect: (r as { perfect: number }).perfect === 1,
    })),
  });
});

// ---------- writes ----------

doc("post", "/tournaments/{id}/register", "Join a tournament (idempotent)", {
  body: registerBodySchema,
  auth: true,
});
tournaments.post(
  "/tournaments/:id/register",
  requireSession,
  jsonBody(registerBodySchema),
  async (c) => {
    const wallet = me(c);
    await rateLimit(
      c.env,
      `tournaments:register:${wallet}`,
      TOURNAMENT_LIMITS.registerPerMinute,
      60,
    );
    const t = await load(c, wallet);
    const r = await register(c.env, t, wallet, nowSecs());
    clearTournamentCache();
    return c.json({ registered: true, created: r.created }, r.created ? 201 : 200);
  },
);

doc("post", "/tournaments/{id}/claim", "Claim your prize", { auth: true });
tournaments.post("/tournaments/:id/claim", requireSession, async (c) => {
  const wallet = me(c);
  await rateLimit(c.env, `tournaments:claim:${wallet}`, 10, 60);
  const t = await load(c, wallet);
  const view = await prizesView(c.env, t, wallet);
  if (!view.root) throw new ApiException("conflict", "Prizes aren't posted yet");
  if (!view.mine) throw new ApiException("not_found", "You have no prize here");
  if (view.mine.claimed) return c.json({ claimed: true, amount: view.mine.amount });
  // Anyone can submit `claim_prize` (it pays the winner's token account). The Worker relayer that
  // submits it is a later step (HUMAN-NEEDED); until then the page shows the proof and ops claims.
  throw new ApiException(
    "upstream_unavailable",
    "Automatic claiming isn't on yet. Your prize is safe on chain.",
    {
      amount: view.mine.amount,
      index: view.mine.index,
      proof: view.mine.proof,
    },
  );
});

doc("post", "/tournaments/{id}/announce", "Tell every entrant something (organizer)", {
  body: announceBodySchema,
  auth: true,
});
tournaments.post(
  "/tournaments/:id/announce",
  requireSession,
  jsonBody(announceBodySchema),
  async (c) => {
    const wallet = me(c);
    const t = await load(c, wallet);
    if (!(await canManage(c.env, t, wallet)))
      throw new ApiException("forbidden", "Only the organizer can do that");
    const a = await createAnnouncement(
      c.env,
      c.executionCtx,
      t,
      wallet,
      c.req.valid("json").text,
      nowSecs(),
    );
    return c.json(a, 201);
  },
);

const zInvite = z.object({ handle: z.string().trim().min(1).max(30) });
doc("post", "/tournaments/{id}/invite", "Invite a player by handle (organizer)", {
  body: zInvite,
  auth: true,
});
tournaments.post("/tournaments/:id/invite", requireSession, jsonBody(zInvite), async (c) => {
  const wallet = me(c);
  await rateLimit(c.env, `tournaments:invite:${wallet}`, 30, 3600);
  const t = await load(c, wallet);
  if (!(await canManage(c.env, t, wallet)))
    throw new ApiException("forbidden", "Only the organizer can do that");
  const target = await walletForHandle(c.env, c.req.valid("json").handle);
  // Same answer for no such handle, blocked, and sanctioned.
  if (!target || !(await canInteract(c.env, wallet, target, "invite")).ok) notAvailable();
  const res = await c.env.DB.prepare(
    `INSERT INTO tournament_invites (tournament_id, wallet, invited_by, created_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (tournament_id, wallet) DO NOTHING`,
  )
    .bind(t.id, target, wallet, nowSecs())
    .run();
  if (res.meta.changes > 0) {
    c.executionCtx.waitUntil(
      notify(c.env, {
        kind: "tournament_invite",
        to: target,
        actor: wallet,
        ref: { type: "tournament", id: t.id },
        dedupeKey: `t:${t.id}:invite:${target}`,
        data: { name: t.title },
      }),
    );
  }
  return c.json({ invited: true }, res.meta.changes > 0 ? 201 : 200);
});

doc(
  "post",
  "/communities/{slug}/tournaments",
  "Create a tournament for a community (owner or admin)",
  {
    body: createCommunityTournamentSchema,
    auth: true,
  },
);
tournaments.post(
  "/communities/:slug/tournaments",
  requireSession,
  jsonBody(createCommunityTournamentSchema),
  async (c) => {
    const wallet = me(c);
    await rateLimit(c.env, `tournaments:create:${wallet}`, 10, 3600);
    const community = await communityBySlug(c.env, c.req.param("slug") ?? "");
    if (!community) notAvailable();
    const id = await createCommunityTournament(c.env, community.id, wallet, c.req.valid("json"));
    clearTournamentCache();
    return c.json({ id }, 201);
  },
);

// ---------- ops (Bearer INDEXER_ADMIN_SECRET) ----------

async function sameSecret(
  given: string | undefined,
  expected: string | undefined,
): Promise<boolean> {
  if (!expected || given === undefined) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const ops: MiddlewareHandler<AppBindings> = async (c, next) => {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
  if (!(await sameSecret(token, c.env.INDEXER_ADMIN_SECRET))) {
    return errorResponse(c, "unauthorized", "Bad admin token");
  }
  await next();
};
tournaments.use("/internal/tournaments", ops);
tournaments.use("/internal/tournaments/*", ops);

/** JSON with sorted keys, so two spellings of the same rules compare equal. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

const hex32 = z.string().regex(/^[0-9a-f]{64}$/);
const zInternalCreate = z.object({
  id: tournamentId,
  kind: z.enum(["daily", "weekly", "monthly", "season", "final", "community"]),
  title: z.string().trim().min(3).max(TOURNAMENT_LIMITS.titleMax),
  description: z.string().trim().max(TOURNAMENT_LIMITS.descriptionMax).default(""),
  startsAt: z.number().int().positive(),
  endsAt: z.number().int().positive(),
  registerUntil: z.number().int().positive().optional(),
  pool: z.string().min(32).max(44).nullable().default(null),
  rules: scoringRulesSchema,
  rulesHash: hex32.optional(),
  entry: entryRulesSchema.default({}),
  prizeTotal: z
    .string()
    .regex(/^\d{1,15}$/)
    .default("0"),
  prizeShares: prizeSharesSchema.default([]),
  chain: z
    .object({
      address: z.string().min(32).max(44),
      id: z.number().int().positive(),
      funded: z
        .string()
        .regex(/^\d{1,15}$/)
        .default("0"),
    })
    .optional(),
});

doc("post", "/internal/tournaments", "Create or update a tournament registry row (ops)", {
  body: zInternalCreate,
});
tournaments.post("/internal/tournaments", jsonBody(zInternalCreate), async (c) => {
  const b = c.req.valid("json");
  if (b.endsAt <= b.startsAt)
    throw new ApiException("bad_request", "The tournament must end after it starts");
  if (!Number.isSafeInteger(Number(b.prizeTotal)))
    throw new ApiException("bad_request", "Prize total too large");
  if (Number(b.prizeTotal) > 0 && !entryGateForPrizes(b.entry)) {
    throw new ApiException(
      "bad_request",
      "Cash prizes need invite-only, community or level 3 and 20 tickets entry rules",
    );
  }
  // Once people have registered, the gate they passed and the prize they play for are fixed:
  // changing either would leave entrants in who fail the new gate. A community tournament keeps
  // its community. Past open, the SQL below changes nothing.
  const prior = await c.env.DB.prepare(
    "SELECT entry, prize_total, entrants, community_id FROM tournaments WHERE id = ?1",
  )
    .bind(b.id)
    .first<{ entry: string; prize_total: number; entrants: number; community_id: string | null }>();
  let entryJson = JSON.stringify(b.entry);
  if (prior?.community_id && b.entry.communityId !== prior.community_id) {
    throw new ApiException("conflict", "A community tournament keeps its community entry rule");
  }
  if (prior && prior.entrants > 0) {
    const same = canonical(JSON.parse(prior.entry)) === canonical(b.entry);
    if (!same || prior.prize_total !== Number(b.prizeTotal)) {
      throw new ApiException(
        "conflict",
        "Players have registered; the entry rules and prize total can't change now",
      );
    }
    // Bind the stored text so the SQL guard below can compare it exactly.
    entryJson = prior.entry;
  }
  const now = nowSecs();
  await c.env.DB.prepare(
    `INSERT INTO tournaments (id, kind, title, description, status, starts_at, ends_at, register_until, pool,
       rules, rules_hash, entry, prize_total, prize_shares, organizer, chain_id, chain_address, funded,
       created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 'draft', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'platform', ?14, ?15, ?16, ?17, ?17)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, description = excluded.description,
       rules_hash = COALESCE(excluded.rules_hash, rules_hash), prize_total = excluded.prize_total,
       prize_shares = excluded.prize_shares, entry = excluded.entry,
       chain_id = COALESCE(excluded.chain_id, chain_id),
       chain_address = COALESCE(excluded.chain_address, chain_address),
       funded = MAX(funded, excluded.funded), updated_at = excluded.updated_at
       WHERE status IN ('draft', 'open')
         AND (entrants = 0 OR (entry = excluded.entry AND prize_total = excluded.prize_total))`,
  )
    .bind(
      b.id,
      b.kind,
      b.title,
      b.description,
      b.startsAt,
      b.endsAt,
      b.registerUntil ?? b.startsAt,
      b.pool,
      JSON.stringify(b.rules),
      b.rulesHash ?? null,
      entryJson,
      Number(b.prizeTotal),
      JSON.stringify(b.prizeShares),
      b.chain?.id ?? null,
      b.chain?.address ?? null,
      Number(b.chain?.funded ?? 0),
      now,
    )
    .run();
  clearTournamentCache();
  return c.json({ id: b.id });
});

doc("post", "/internal/tournaments/{id}/result", "Publish the prize tree (ops)", {
  body: resultBodySchema,
});
tournaments.post("/internal/tournaments/:id/result", jsonBody(resultBodySchema), async (c) => {
  const id = c.req.param("id") ?? "";
  if (!TOURNAMENT_ID_RE.test(id)) throw new ApiException("not_found", "No such tournament");
  const t = await getTournament(c.env, id, true);
  if (!t) throw new ApiException("not_found", "No such tournament");
  await acceptResult(c.env, t, c.req.valid("json"), nowSecs());
  clearTournamentCache();
  return c.json({ id, prizes: c.req.valid("json").prizes.length });
});

// What the chain says about the escrow, until the indexer handlers land (ADR 0020 D): the ops
// scripts report it after the transaction confirms. Idempotent: the same body twice changes nothing.
const zChain = z.object({
  funded: z
    .string()
    .regex(/^\d{1,15}$/)
    .optional(),
  root: hex32.optional(),
  rootSig: z.string().min(64).max(100).optional(),
  claimDeadline: z.number().int().positive().optional(),
  claims: z.number().int().min(0).max(100_000).optional(),
  reclaimed: z.boolean().optional(),
  /** Wallets whose prize is claimed on chain. */
  claimed: z
    .array(
      z.object({ wallet: z.string().min(32).max(44), sig: z.string().min(64).max(100).optional() }),
    )
    .max(TOURNAMENT_LIMITS.maxPrizes)
    .optional(),
});
doc("post", "/internal/tournaments/{id}/chain", "Record escrow state seen on chain (ops)", {
  body: zChain,
});
tournaments.post("/internal/tournaments/:id/chain", jsonBody(zChain), async (c) => {
  const id = c.req.param("id") ?? "";
  const t = await getTournament(c.env, id, true);
  if (!t) throw new ApiException("not_found", "No such tournament");
  const b = c.req.valid("json");
  const now = nowSecs();
  const stmts = [
    c.env.DB.prepare(
      `UPDATE tournaments SET funded = MAX(funded, COALESCE(?2, 0)), root = COALESCE(root, ?3),
              root_sig = COALESCE(?4, root_sig), claim_deadline = COALESCE(?5, claim_deadline),
              claims = MAX(claims, COALESCE(?6, 0)), reclaimed = MAX(reclaimed, ?7), updated_at = ?8,
              status = CASE WHEN status = 'scoring' AND final_step >= 3 AND COALESCE(root, ?3) IS NOT NULL
                            THEN 'paid' ELSE status END
        WHERE id = ?1`,
    ).bind(
      id,
      b.funded === undefined ? null : Number(b.funded),
      b.root ?? null,
      b.rootSig ?? null,
      b.claimDeadline ?? null,
      b.claims ?? null,
      b.reclaimed ? 1 : 0,
      now,
    ),
    ...(b.claimed ?? []).map((w) =>
      c.env.DB.prepare(
        `UPDATE tournament_prizes SET claimed = 1, claim_sig = COALESCE(?3, claim_sig)
          WHERE tournament_id = ?1 AND wallet = ?2`,
      ).bind(id, w.wallet, w.sig ?? null),
    ),
  ];
  await c.env.DB.batch(stmts);
  clearTournamentCache();
  return c.json({ id });
});

const zHeld = z.object({ held: z.boolean() });
doc("post", "/internal/tournaments/{id}/held", "Release or hold a tournament's text (ops)", {
  body: zHeld,
});
tournaments.post("/internal/tournaments/:id/held", jsonBody(zHeld), async (c) => {
  const id = c.req.param("id") ?? "";
  const t = await getTournament(c.env, id, true);
  if (!t) throw new ApiException("not_found", "No such tournament");
  await c.env.DB.prepare("UPDATE tournaments SET held = ?2, updated_at = ?3 WHERE id = ?1")
    .bind(id, c.req.valid("json").held ? 1 : 0, nowSecs())
    .run();
  clearTournamentCache();
  return c.json({ id });
});

const zInputsQuery = z.object({
  part: z.enum(["entrants", "rounds", "tickets", "zeroed"]),
  cursor: z.string().max(64).default(""),
});
doc(
  "get",
  "/internal/tournaments/{id}/inputs",
  "Everything the scoring script reads, paged (ops)",
  {
    query: zInputsQuery,
  },
);
tournaments.get("/internal/tournaments/:id/inputs", queryParams(zInputsQuery), async (c) => {
  const id = c.req.param("id") ?? "";
  const t = await getTournament(c.env, id, true);
  if (!t) throw new ApiException("not_found", "No such tournament");
  const { part, cursor } = c.req.valid("query");
  const PAGE = 500;
  const pool = t.pool;
  let sql: string;
  let args: unknown[];
  switch (part) {
    case "entrants":
      sql = `SELECT wallet, registered_at AS registeredAt FROM tournament_entries
              WHERE tournament_id = ?1 AND wallet > ?2 AND NOT ${bannedSql("tournament_entries.wallet", "?1", "?4")}
              ORDER BY wallet LIMIT ?3`;
      args = [t.id, cursor, PAGE, nowSecs()];
      break;
    case "rounds":
      sql = `SELECT r.address, r.lock_ts AS lockTs, r.result_mask AS resultMask, p.legs
               FROM rounds r JOIN pools p ON p.address = r.pool
              WHERE r.pool = ?1 AND r.state = 1 AND r.has_result = 1 AND r.lock_ts >= ?2 AND r.lock_ts < ?3
                AND r.address > ?4 ORDER BY r.address LIMIT ?5`;
      args = [
        pool ?? (await (await import("../tournaments/scoring")).classicPool()),
        t.starts_at,
        t.ends_at,
        cursor,
        PAGE,
      ];
      break;
    case "tickets":
      sql = `SELECT tk.address, tk.owner AS wallet, tk.round, tk.picks, tk.entry_at AS at, tk.entry_slot AS slot,
                    tk.poster IS NOT NULL AS tail
               FROM tickets tk JOIN tournament_entries e ON e.wallet = tk.owner AND e.tournament_id = ?1
               JOIN rounds r ON r.address = tk.round
              WHERE r.pool = ?2 AND r.state = 1 AND r.has_result = 1 AND r.lock_ts >= ?3 AND r.lock_ts < ?4
                AND tk.picks IS NOT NULL AND tk.entry_at IS NOT NULL AND tk.address > ?5
                AND NOT ${bannedSql("tk.owner", "?1", "?7")}
              ORDER BY tk.address LIMIT ?6`;
      args = [
        t.id,
        pool ?? (await (await import("../tournaments/scoring")).classicPool()),
        t.starts_at,
        t.ends_at,
        cursor,
        PAGE,
        nowSecs(),
      ];
      break;
    default:
      sql = `SELECT DISTINCT tk.address FROM tickets tk
               JOIN tournament_entries e ON e.wallet = tk.owner AND e.tournament_id = ?1
              WHERE EXISTS (SELECT 1 FROM board_flags f WHERE f.wallet = tk.owner AND f.related = tk.poster
                              AND f.status IN ('open', 'confirmed'))
                AND tk.address > ?2 ORDER BY tk.address LIMIT ?3`;
      args = [t.id, cursor, PAGE];
  }
  const { results } = await c.env.DB.prepare(sql)
    .bind(...args)
    .all<Record<string, unknown>>();
  const last = results[results.length - 1];
  const key = part === "entrants" ? "wallet" : "address";
  return c.json({
    tournament: { id: t.id, startsAt: t.starts_at, endsAt: t.ends_at, rules: JSON.parse(t.rules) },
    part,
    items: results,
    next: results.length === PAGE && last ? String(last[key]) : null,
  });
});
