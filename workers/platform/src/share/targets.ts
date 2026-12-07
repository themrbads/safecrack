// Owned by workstream: sharing-growth. Card models and Open Graph text for share links, built
// from the indexer's read model and (when it exists) profiles-stats' `profiles` table.
// Only public data: what the chain shows, minus whatever the player hid. Unknown ids return
// null, and callers fall back to the default tags and image (never an error page).
import { normalizeReferralCode } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { CRYPTO_POOL } from "../lib/game/deployment";
import type { Call, CardModel } from "./cards";

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SLUG = /^[a-zA-Z0-9_.-]{1,64}$/;

export const shortWallet = (w: string) => `${w.slice(0, 4)}...${w.slice(-4)}`;

/** play-USDC base units (6 decimals) as "1,250.00". */
export const usdc = (n: number) =>
  (n / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Only explicitly public profiles may associate a known wallet with its handle. */
const publicIdentity = (alias: string) =>
  `${alias}.wallet_visibility = 'public' AND ${alias}.profile_visibility = 'public'`;

/** Read a privacy-sensitive model. A missing binding, table, or transient error gets generic tags. */
async function privateRead<T>(env: Env, sql: string, value: string): Promise<T | null> {
  try {
    return await env.DB.prepare(sql).bind(value).first<T>();
  } catch {
    return null;
  }
}

/** A wallet without a profile is public. A wallet with a hidden or private profile is unavailable. */
function publicPlayerQuery(id: string): { sql: string; value: string } {
  const wallet = WALLET.test(id);
  const column = wallet ? "wallet" : "handle";
  return {
    sql: `SELECT p.wallet, p.handle FROM profiles p WHERE p.${column} = ?1 AND ${publicIdentity("p")}
      ${wallet ? "UNION ALL SELECT ?1, NULL WHERE NOT EXISTS (SELECT 1 FROM profiles WHERE wallet = ?1)" : ""}`,
    value: wallet ? id : id.toLowerCase(),
  };
}

interface PublicPlayerRow {
  wallet: string;
  handle: string | null;
}

const playerName = (p: PublicPlayerRow) => (p.handle ? `@${p.handle}` : shortWallet(p.wallet));

interface RoundRow {
  address: string;
  round_id: number;
  state: number;
  tickets: number;
  pot: number | null;
  winners: number | null;
  result_mask: number | null;
  legs: string;
  stake: number;
  carry: number;
}

const ROUND_SQL = `SELECT r.address, r.round_id, r.state, r.tickets, r.pot, r.winners, r.result_mask,
  p.legs, p.stake, p.carry FROM rounds r JOIN pools p ON p.address = r.pool`;

const legLabels = (legs: string): string[] => {
  try {
    return (JSON.parse(legs) as { label: string }[]).map((l) => l.label);
  } catch {
    return [];
  }
};

const STATES = ["open", "settled", "void"] as const;

/** Calls for `picks` (bit i = YES on leg i), marked right or wrong when `result` is known. */
export function callsOf(labels: string[], picks: number, result: number | null): Call[] {
  return labels.slice(0, 5).map((label, i) => {
    const yes = ((picks >> i) & 1) === 1;
    return { label, yes, hit: result === null ? null : yes === (((result >> i) & 1) === 1) };
  });
}

async function vaultModel(env: Env, roundId: string): Promise<CardModel | null> {
  if (!/^\d{1,12}$/.test(roundId)) return null;
  const r = await env.DB.prepare(`${ROUND_SQL} WHERE r.pool = ? AND r.round_id = ?`)
    .bind(CRYPTO_POOL, Number(roundId))
    .first<RoundRow>();
  if (!r) return null;
  const labels = legLabels(r.legs);
  const state = STATES[r.state] ?? "open";
  const settled = state === "settled" && r.result_mask !== null;
  return {
    kind: "vault",
    roundId: String(r.round_id),
    state,
    pot: usdc(r.pot ?? r.tickets * r.stake + (state === "open" ? r.carry : 0)),
    tickets: r.tickets,
    winners: settled ? (r.winners ?? 0) : null,
    calls: settled
      ? labels
          .slice(0, 5)
          .map((label, i) => ({ label, yes: (((r.result_mask as number) >> i) & 1) === 1 }))
      : null,
    legs: labels,
  };
}

interface TicketRow {
  owner: string | null;
  who_wallet: string | null;
  who_handle: string | null;
  picks: number | null;
  outcome: string | null;
  payout_owner: number | null;
  round_id: number | null;
  state: number;
  result_mask: number | null;
  legs: string;
}

async function ticketModel(env: Env, ticket: string): Promise<CardModel | null> {
  if (!WALLET.test(ticket)) return null;
  const t = await privateRead<TicketRow>(
    env,
    `SELECT t.owner, t.picks, t.outcome, t.payout_owner, r.round_id, r.state, r.result_mask, p.legs,
       CASE WHEN player.wallet IS NULL OR (${publicIdentity("player")}) THEN t.owner END AS who_wallet,
       CASE WHEN ${publicIdentity("player")} THEN player.handle END AS who_handle
     FROM tickets t JOIN rounds r ON r.address = t.round JOIN pools p ON p.address = t.pool
     LEFT JOIN profiles player ON player.wallet = t.owner
     WHERE t.address = ? AND t.entry_slot IS NOT NULL`,
    ticket,
  );
  if (!t || t.owner === null || t.picks === null || t.round_id === null) return null;
  const labels = legLabels(t.legs);
  const result = t.state === 1 ? t.result_mask : null;
  const calls = callsOf(labels, t.picks, result);
  const outcome = (t.outcome ?? "pending") as "pending" | "won" | "lost" | "refunded";
  return {
    kind: "ticket",
    roundId: String(t.round_id),
    outcome,
    who: t.who_wallet ? playerName({ wallet: t.who_wallet, handle: t.who_handle }) : null,
    calls,
    score: result === null ? null : calls.filter((c) => c.hit).length,
    payout: outcome === "won" && t.payout_owner ? usdc(t.payout_owner) : null,
  };
}

async function holdsTicket(env: Env, wallet: string): Promise<boolean> {
  const row = await privateRead<{ n: number }>(
    env,
    "SELECT 1 AS n FROM tickets WHERE owner = ?1 AND entry_slot IS NOT NULL LIMIT 1",
    wallet,
  );
  return row !== null;
}

async function profileModel(env: Env, id: string): Promise<CardModel | null> {
  const player = publicPlayerQuery(id);
  const row = await privateRead<
    PublicPlayerRow & {
      tickets: number;
      vaults: number;
      won: number;
      first_at: number | null;
    }
  >(
    env,
    `WITH player AS (${player.sql})
     SELECT p.wallet, p.handle, COUNT(t.address) AS tickets, COUNT(DISTINCT t.round) AS vaults,
       COALESCE(SUM(t.outcome = 'won'), 0) AS won, MIN(t.entry_at) AS first_at
     FROM player p LEFT JOIN tickets t ON t.owner = p.wallet AND t.entry_slot IS NOT NULL
     GROUP BY p.wallet, p.handle`,
    player.value,
  );
  if (!row) return null;
  // A wallet with no profile only gets a card once it holds a ticket, so nobody can make the
  // server draw (and store) a card for every address they can invent.
  if (!row.handle && row.tickets === 0) return null;
  return {
    kind: "profile",
    who: playerName(row),
    tickets: row.tickets,
    vaults: row.vaults,
    won: row.won,
    firstTicketAt: row.first_at,
  };
}

const humanize = (id: string) =>
  id
    .replace(/[-_.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (ch) => ch.toUpperCase());

/** Card model for a card id (`vault/76`, `ticket/<addr>`, `u/<handle>[/<achievement>]`, ...). */
export async function modelFor(env: Env, cardId: string): Promise<CardModel | null> {
  const parts = cardId.split("/").map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return "";
    }
  });
  const [type, id, sub] = parts;
  if (parts.length > 3 || (id !== undefined && !SLUG.test(id))) return null;
  switch (type) {
    case "vault":
      return id ? vaultModel(env, id) : null;
    case "ticket":
      return id ? ticketModel(env, id) : null;
    case "u": {
      if (!id) return null;
      if (sub === undefined) return profileModel(env, id);
      if (!SLUG.test(sub)) return null;
      // Achievement names come from progression's definitions once it ships; until then the id.
      const player = publicPlayerQuery(id);
      const p = await privateRead<PublicPlayerRow>(env, player.sql, player.value);
      if (!p) return null;
      if (!p.handle && !(await holdsTicket(env, p.wallet))) return null;
      return {
        kind: "achievement",
        who: playerName(p),
        name: humanize(sub),
        description: "Earned by making calls on Safecrack.",
      };
    }
    case "t":
      // Wired when tournaments ships: standings from its table. Sample rows until then.
      return id
        ? {
            kind: "tournament",
            name: humanize(id),
            sample: true,
            rows: [
              { rank: 1, name: "Top player", score: "—" },
              { rank: 2, name: "Second place", score: "—" },
              { rank: 3, name: "Third place", score: "—" },
            ],
          }
        : null;
    case "c":
      // Wired when communities ships. Sample text until then.
      return id
        ? {
            kind: "community",
            name: humanize(id),
            line: "Make your calls together, every 15 minutes.",
            sample: true,
          }
        : null;
    case "invite":
      return { kind: "invite" };
    case "default":
      return { kind: "default" };
    default:
      return null;
  }
}

export interface ShareMeta {
  title: string;
  description: string;
  /** Card id to render, or null for the static default image. */
  cardId: string | null;
  model: CardModel | null;
}

const DEFAULT_META: ShareMeta = {
  title: "Play Safecrack",
  description:
    "Five yes-or-no calls on SOL and BTC every 15 minutes. All five right splits the pot. Solana devnet, play money.",
  cardId: null,
  model: null,
};

function describe(model: CardModel): { title: string; description: string } {
  switch (model.kind) {
    case "vault":
      return model.state === "settled"
        ? {
            title: `Safecrack vault #${model.roundId}: ${model.winners ? `cracked by ${model.winners}` : "nobody cracked it"}`,
            description: `${model.tickets} tickets, pot ${model.pot} play-USDC. ${model.winners ? "The winners split the pot." : "The pot carries over to the next vault."}`,
          }
        : model.state === "void"
          ? {
              title: `Safecrack vault #${model.roundId} was voided`,
              description: "Every ticket was refunded.",
            }
          : {
              title: `Safecrack vault #${model.roundId}: ${model.pot} play-USDC in the pot`,
              description: `${model.tickets} tickets so far. Make five yes-or-no calls on SOL and BTC before it locks.`,
            };
    case "ticket": {
      const by = model.who ? `${model.who}'s` : "A";
      return model.outcome === "won"
        ? {
            title: `${by} ticket cracked vault #${model.roundId}`,
            description: `All five calls right${model.payout ? `, ${model.payout} play-USDC` : ""}.`,
          }
        : {
            title: `${by} ticket in Safecrack vault #${model.roundId}`,
            description:
              model.score === null
                ? "Five calls on SOL and BTC. Tail it or beat it."
                : `${model.score} of 5 calls right.`,
          };
    }
    case "profile":
      return {
        title: `${model.who ?? "A player"} on Safecrack`,
        description: `${model.tickets} tickets in ${model.vaults} vaults, ${model.won} cracked.`,
      };
    case "achievement":
      return {
        title: `${model.who ?? "A player"} unlocked ${model.name}`,
        description: model.description,
      };
    case "tournament":
      return { title: `${model.name} on Safecrack`, description: "Tournament standings." };
    case "community":
      return { title: `${model.name} on Safecrack`, description: model.line };
    case "invite":
      return { title: "You're invited to Safecrack", description: DEFAULT_META.description };
    case "default":
      return { title: DEFAULT_META.title, description: DEFAULT_META.description };
  }
}

/** These paths can include a player's name or stats and must use current privacy settings. */
export const playerPreviewPath = (path: string, search: URLSearchParams): boolean =>
  path.startsWith("/play/u/") || (path.startsWith("/play/vault/") && search.has("t"));

/**
 * Open Graph text and card for an app path under /play/ (with its query). Unknown paths and
 * ids give the default meta.
 */
export async function metaForPath(
  env: Env,
  path: string,
  search: URLSearchParams,
): Promise<ShareMeta> {
  const m = path.match(/^\/play\/(vault|u|t|c|r)\/([^/]+)\/?$/);
  if (!m) return DEFAULT_META;
  const [, type, raw] = m as [string, string, string];
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return DEFAULT_META;
  }
  let cardId: string;
  if (type === "vault") {
    const t = search.get("t");
    cardId = t && WALLET.test(t) ? `ticket/${t}` : `vault/${id}`;
  } else if (type === "u") {
    const a = search.get("a");
    cardId = a && SLUG.test(a) ? `u/${encodeURIComponent(id)}/${a}` : `u/${encodeURIComponent(id)}`;
  } else if (type === "r") {
    // The invite card never names the referrer; a bad code still gets the invite tags.
    cardId = normalizeReferralCode(id) ? "invite" : "default";
  } else {
    cardId = `${type}/${encodeURIComponent(id)}`;
  }
  if (!SLUG.test(id) && type !== "r") return DEFAULT_META;
  const model = await modelFor(env, cardId);
  if (!model) return DEFAULT_META;
  // A ticket shared from another vault's page: trust the ticket, not the URL's round id.
  return { ...describe(model), cardId, model };
}
