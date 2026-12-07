// Owned by workstream: profiles-stats. Profile cards: how chat, discussions, communities,
// notifications and boards show a person (wave3-contracts.md, contract 6).
//
// A card applies the owner's privacy choices for the viewer: a hidden wallet is never in it, and
// a private profile has no link.
//
// NEVER serialise the Map keys of getProfileCards. They are the wallets the caller passed in, for
// the caller's own joins; a response that carries the key next to the card ties a hidden wallet
// to its handle. Send the card alone (its `wallet` is already null when hidden).
import { DEFAULT_AVATAR, type ProfileCard } from "@safecrack/shared";
import type { Env } from "../lib/env";

export interface CardRow {
  handle: string | null;
  display_name: string | null;
  avatar: string;
  wallet_visibility: "public" | "hidden";
  profile_visibility: "public" | "private";
  hide_from_boards: number;
}

const CARD_COLUMNS =
  "wallet, handle, display_name, avatar, wallet_visibility, profile_visibility, hide_from_boards";
/** D1 binds at most 100 parameters per statement. */
const CHUNK = 90;

/**
 * How long another isolate may keep serving a privacy setting after the owner changes it. The
 * editing isolate forgets at once; the rest re-read within this bound. Cards are read on hot
 * paths (every chat message list), so a short cache still saves most D1 reads.
 */
export const PRIVACY_LAG_MS = 5_000;
const TTL_MS = PRIVACY_LAG_MS;
const MAX_ENTRIES = 2000;
const cache = new Map<string, { at: number; row: CardRow | null }>();

export function forgetCard(wallet: string) {
  cache.delete(wallet);
}
export const clearCardCache = () => cache.clear();

/** One card from a profile row (null: the wallet never made a profile). */
export function cardFor(wallet: string, row: CardRow | null, viewer?: string): ProfileCard {
  const owner = wallet === viewer;
  const hidden = row?.wallet_visibility === "hidden";
  const shownWallet = hidden && !owner ? null : wallet;
  const isPrivate = row?.profile_visibility === "private" && !owner;
  return {
    wallet: shownWallet,
    handle: row?.handle ?? null,
    displayName: row?.display_name ?? null,
    avatar: row?.avatar ?? DEFAULT_AVATAR,
    walletHidden: hidden,
    private: row?.profile_visibility === "private",
    hideFromBoards: row?.hide_from_boards === 1,
    href: isPrivate
      ? null
      : row?.handle
        ? `/u/${row.handle}`
        : shownWallet
          ? `/u/${shownWallet}`
          : null,
  };
}

/**
 * Cards for many wallets in one D1 round trip (cached ones cost nothing). Keyed by the wallets
 * passed in: use the keys for server-side joins only, never in a response.
 */
export async function getProfileCards(
  env: Pick<Env, "DB">,
  wallets: readonly string[],
  viewer?: string,
  nowMs = Date.now(),
  { fresh = false } = {},
): Promise<Map<string, ProfileCard>> {
  const unique = [...new Set(wallets)];
  const rows = new Map<string, CardRow | null>();
  const missing: string[] = [];
  for (const w of unique) {
    const hit = cache.get(w);
    if (!fresh && hit && nowMs - hit.at <= TTL_MS) rows.set(w, hit.row);
    else missing.push(w);
  }
  if (missing.length) {
    const chunks: string[][] = [];
    for (let i = 0; i < missing.length; i += CHUNK) chunks.push(missing.slice(i, i + CHUNK));
    const results = await env.DB.batch(
      chunks.map((c) =>
        env.DB.prepare(
          `SELECT ${CARD_COLUMNS} FROM profiles WHERE wallet IN (${c.map(() => "?").join(",")})`,
        ).bind(...c),
      ),
    );
    const found = new Map<string, CardRow>();
    for (const r of results) {
      for (const row of r.results as (CardRow & { wallet: string })[]) found.set(row.wallet, row);
    }
    for (const w of missing) {
      const row = found.get(w) ?? null;
      rows.set(w, row);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
      cache.set(w, { at: nowMs, row });
    }
  }
  return new Map(unique.map((w) => [w, cardFor(w, rows.get(w) ?? null, viewer)]));
}

export async function getProfileCard(
  env: Pick<Env, "DB">,
  wallet: string,
  viewer?: string,
): Promise<ProfileCard> {
  return (await getProfileCards(env, [wallet], viewer)).get(wallet) as ProfileCard;
}
