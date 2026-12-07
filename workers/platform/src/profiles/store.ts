// Owned by workstream: profiles-stats. Profile rows, privacy, and the 5 s isolate cache.
// A public profile read is one D1 round trip (profile + player_stats in one batch), or none
// within 5 s in the same isolate.
import {
  cleanText,
  DEFAULT_AVATAR,
  DISPLAY_NAME_PROBLEMS,
  displayNameProblem,
  HANDLE_CHANGE_SECS,
  HANDLE_PATTERN,
  HANDLE_PROBLEMS,
  HANDLE_RELEASE_SECS,
  handleKey,
  handleProblem,
  normalizeHandle,
  type ProfileUpdate,
} from "@safecrack/shared";
import { ApiException } from "../lib/errors";
import { forgetCard, PRIVACY_LAG_MS } from "./cards";
import type { StatsSummary } from "./summary";

export interface ProfileRow {
  wallet: string;
  handle: string | null;
  handle_key: string | null;
  display_name: string | null;
  bio: string | null;
  avatar: string;
  wallet_visibility: "public" | "hidden";
  profile_visibility: "public" | "private";
  hide_from_boards: number;
  handle_changed_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface StatsRow {
  summary: string;
  first_played_at: number | null;
  updated_at: number;
}

/** A wallet's profile and stats as stored; `profile` is null for a wallet that never signed in. */
export interface Target {
  wallet: string;
  profile: ProfileRow | null;
  stats: StatsRow | null;
}

// ---------------------------------------------------------------------------------------------
// Isolate cache, per isolate. Cache API does nothing on *.workers.dev, and KV writes on the hot
// path would burn the 1k/day budget. Kept to 5 s because it holds the privacy columns: an edit
// clears this isolate at once, and other isolates serve the old setting for at most 5 s
// (PRIVACY_LAG_MS, wave3-contracts.md contract 6).
const TTL_MS = PRIVACY_LAG_MS;
const MAX_ENTRIES = 500;
const cache = new Map<string, { at: number; value: Target | null }>();

function cached(key: string, now: number): Target | null | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (now - hit.at > TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function remember(key: string, value: Target | null, now: number) {
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: now, value });
}

/** Drop a wallet's cached entries in this isolate (after its owner edits the profile). */
export function forget(wallet: string, handles: (string | null)[] = []) {
  cache.delete(`w:${wallet}`);
  forgetCard(wallet);
  for (const h of handles) if (h) cache.delete(`h:${h}`);
}

export const clearProfileCache = () => cache.clear();

// ---------------------------------------------------------------------------------------------
// Reads

export async function targetByWallet(db: D1Database, wallet: string, nowMs = Date.now()) {
  const key = `w:${wallet}`;
  const hit = cached(key, nowMs);
  if (hit !== undefined) return hit;
  const [p, s] = await db.batch([
    db.prepare("SELECT * FROM profiles WHERE wallet = ?").bind(wallet),
    db
      .prepare("SELECT summary, first_played_at, updated_at FROM player_stats WHERE wallet = ?")
      .bind(wallet),
  ]);
  const profile = (p?.results[0] as ProfileRow | undefined) ?? null;
  const stats = (s?.results[0] as StatsRow | undefined) ?? null;
  const value = profile || stats ? { wallet, profile, stats } : null;
  remember(key, value, nowMs);
  return value;
}

export async function targetByHandle(db: D1Database, rawHandle: string, nowMs = Date.now()) {
  const handle = normalizeHandle(rawHandle);
  // Not a handle shape: no lookup, and nothing cached for junk strings.
  if (!HANDLE_PATTERN.test(handle)) return null;
  const key = `h:${handle}`;
  const hit = cached(key, nowMs);
  if (hit !== undefined) return hit;
  const [p, s] = await db.batch([
    db.prepare("SELECT * FROM profiles WHERE handle = ?").bind(handle),
    db
      .prepare(
        `SELECT summary, first_played_at, updated_at FROM player_stats
         WHERE wallet = (SELECT wallet FROM profiles WHERE handle = ?)`,
      )
      .bind(handle),
  ]);
  const profile = (p?.results[0] as ProfileRow | undefined) ?? null;
  const stats = (s?.results[0] as StatsRow | undefined) ?? null;
  const value = profile ? { wallet: profile.wallet, profile, stats } : null;
  remember(key, value, nowMs);
  return value;
}

/** Can `viewer` see this profile at all? Private profiles are the owner's alone. */
export const canView = (t: Target, viewer: string | undefined) =>
  t.wallet === viewer || (t.profile?.profile_visibility ?? "public") === "public";

export const walletHidden = (t: Target) => t.profile?.wallet_visibility === "hidden";

/** Chain-derived details can correlate an otherwise hidden wallet with its public handle. */
export const canViewChainActivity = (t: Target, viewer: string | undefined) =>
  !walletHidden(t) || t.wallet === viewer;

// ---------------------------------------------------------------------------------------------
// What the API returns

export function publicProfile(t: Target, viewer: string | undefined) {
  const p = t.profile;
  const owner = t.wallet === viewer;
  const hidden = walletHidden(t);
  const showActivity = canViewChainActivity(t, viewer);
  const summary = showActivity && t.stats ? (JSON.parse(t.stats.summary) as StatsSummary) : null;
  return {
    handle: p?.handle ?? null,
    displayName: p?.display_name ?? null,
    bio: p?.bio ?? null,
    avatar: p?.avatar ?? DEFAULT_AVATAR,
    /** Null when the owner hid it (owners always see their own). */
    wallet: showActivity ? t.wallet : null,
    walletHidden: hidden,
    /** Profile creation, or the first ticket for a wallet that never signed in. */
    createdAt: p?.created_at ?? (showActivity ? t.stats?.first_played_at : null) ?? null,
    isOwner: owner,
    headline: summary && {
      vaults: summary.totals.vaults,
      tickets: summary.totals.tickets,
      correct: summary.totals.correct,
      calls: summary.totals.calls,
      accuracy: summary.accuracy.overall.pct,
      sol: summary.accuracy.byAsset.SOL.pct,
      btc: summary.accuracy.byAsset.BTC.pct,
      currentStreak: summary.streak.current,
      bestStreak: summary.streak.best,
      bestRound: summary.bestRound,
      favouriteMode: summary.favouriteMode,
    },
    ...(owner && p
      ? {
          settings: {
            walletVisibility: p.wallet_visibility,
            profileVisibility: p.profile_visibility,
            hideFromBoards: p.hide_from_boards === 1,
            handleChangeableAt:
              p.handle && p.handle_changed_at ? p.handle_changed_at + HANDLE_CHANGE_SECS : null,
          },
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Writes

/** Created lazily on first use after sign-in; a no-op when the row exists. */
export async function ensureProfile(db: D1Database, wallet: string, now: number) {
  await db
    .prepare(
      `INSERT INTO profiles (wallet, avatar, created_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(wallet) DO NOTHING`,
    )
    .bind(wallet, DEFAULT_AVATAR, now, now)
    .run();
}

const badRequest = (message: string, details: Record<string, unknown>) =>
  new ApiException("bad_request", message, details);

/** Apply an edit from the owner. Throws ApiException (400 / 409 / 429) on a rule. */
export async function updateProfile(
  db: D1Database,
  wallet: string,
  body: ProfileUpdate,
  now: number,
): Promise<{ before: ProfileRow; after: ProfileRow }> {
  await ensureProfile(db, wallet, now);
  const before = (await db
    .prepare("SELECT * FROM profiles WHERE wallet = ?")
    .bind(wallet)
    .first<ProfileRow>()) as ProfileRow;
  const after: ProfileRow = { ...before, updated_at: now };
  const history: D1PreparedStatement[] = [];
  const heldSince = now - HANDLE_RELEASE_SECS;

  if (body.handle !== undefined) {
    const handle = normalizeHandle(body.handle);
    if (handle !== before.handle) {
      const problem = handleProblem(handle);
      if (problem) throw badRequest(HANDLE_PROBLEMS[problem], { problem, field: "handle" });
      if (
        before.handle &&
        before.handle_changed_at &&
        now - before.handle_changed_at < HANDLE_CHANGE_SECS
      ) {
        const at = before.handle_changed_at + HANDLE_CHANGE_SECS;
        throw new ApiException("rate_limited", "You can change your handle once a week", {
          retryAt: at,
        });
      }
      const key = handleKey(handle);
      const held = await db
        .prepare("SELECT wallet FROM handle_history WHERE handle_key = ? AND released_at > ?")
        .bind(key, heldSince)
        .first<{ wallet: string }>();
      if (held && held.wallet !== wallet) {
        throw new ApiException("conflict", "That handle was in use recently. Pick another", {
          problem: "recently_used",
        });
      }
      after.handle = handle;
      after.handle_key = key;
      after.handle_changed_at = now;
      history.push(db.prepare("DELETE FROM handle_history WHERE handle_key = ?").bind(key));
      if (before.handle) {
        history.push(
          db
            .prepare(
              `INSERT INTO handle_history (handle_key, handle, wallet, released_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(handle_key) DO UPDATE SET handle = excluded.handle,
                 wallet = excluded.wallet, released_at = excluded.released_at`,
            )
            .bind(before.handle_key ?? handleKey(before.handle), before.handle, wallet, now),
        );
      }
    }
  }
  if (body.displayName !== undefined) {
    if (!body.displayName) after.display_name = null;
    else {
      const name = cleanText(body.displayName);
      const problem = displayNameProblem(name);
      if (problem) {
        throw badRequest(DISPLAY_NAME_PROBLEMS[problem], { problem, field: "displayName" });
      }
      // A display name that reads as someone else's handle (current or held) is impersonation.
      const key = handleKey(name);
      const other = await db
        .prepare(
          `SELECT wallet FROM profiles WHERE handle_key = ? AND wallet != ?
           UNION ALL
           SELECT wallet FROM handle_history WHERE handle_key = ? AND wallet != ? AND released_at > ?
           LIMIT 1`,
        )
        .bind(key, wallet, key, wallet, heldSince)
        .first();
      if (other) {
        throw badRequest("That name reads as another player's handle", {
          problem: "looks_like_handle",
          field: "displayName",
        });
      }
      after.display_name = name;
    }
  }
  if (body.bio !== undefined) after.bio = body.bio ? cleanText(body.bio) || null : null;
  if (body.avatar !== undefined) after.avatar = body.avatar;
  if (body.walletVisibility !== undefined) after.wallet_visibility = body.walletVisibility;
  if (body.profileVisibility !== undefined) after.profile_visibility = body.profileVisibility;
  if (body.hideFromBoards !== undefined) after.hide_from_boards = body.hideFromBoards ? 1 : 0;

  try {
    await db.batch([
      db
        .prepare(
          `UPDATE profiles SET handle = ?, handle_key = ?, display_name = ?, bio = ?, avatar = ?,
             wallet_visibility = ?, profile_visibility = ?, hide_from_boards = ?,
             handle_changed_at = ?, updated_at = ?
           WHERE wallet = ?`,
        )
        .bind(
          after.handle,
          after.handle_key,
          after.display_name,
          after.bio,
          after.avatar,
          after.wallet_visibility,
          after.profile_visibility,
          after.hide_from_boards,
          after.handle_changed_at,
          now,
          wallet,
        ),
      ...history,
    ]);
  } catch (err) {
    if (String(err).includes("UNIQUE")) {
      throw new ApiException("conflict", "That handle is taken", { problem: "taken" });
    }
    throw err;
  }
  forget(wallet, [before.handle, after.handle]);
  return { before, after };
}
