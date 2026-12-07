// Owned by workstream: sharing-growth. Solana Actions (Blinks) for a vault, spec v2.4
// (github.com/solana-developers/solana-actions, checked 2026-12-04):
//   GET  /actions.json                     maps /play/vault/* to the API below
//   GET  /api/v1/actions/vault/:roundId    title, card icon, buttons
//   POST /api/v1/actions/vault/:roundId    {account} -> a ticket transaction, or a link
// View-and-tail is always on with FEATURE_SHARE. Buying from a Blink also needs
// FEATURE_BLINK_BUY=on (docs/adr/0007): the relayer pays the fee, so it goes through the same
// checks, limits and daily budget as /game/relay. Errors use the spec's shape: {message} + 4xx/5xx.
import { type Address, address, getBase64EncodedWireTransaction, isAddress } from "@solana/kit";
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppBindings, Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { guardSpend } from "../lib/game/budget";
import { CRYPTO_POOL } from "../lib/game/deployment";
import { ownerTokenAccount, tokenAmount } from "../lib/game/reads";
import { checkRelayTx, cosign, decodeWireTransaction, prepareTicketTx } from "../lib/game/tickets";
import { rateLimit, refundLimit } from "../lib/rate-limit";
import { getHotKey } from "../lib/solana/hot-key";
import { getRpc, latestBlockhash, type Rpc } from "../lib/solana/rpc";
import type { Job } from "../jobs";
import { getProfileCards } from "../profiles/cards";
import { cardRef } from "./og";
import { modelFor } from "./targets";

export const ACTION_VERSION = "2.4";
/** CAIP-2 id of Solana devnet. */
export const DEVNET_CHAIN = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
/** Tickets close this long before lock in a Blink, so the transaction can land in time. */
export const LOCK_MARGIN_SECS = 30;
export const ACTION_POSTS_PER_IP_PER_MINUTE = 10;
/** All Blink buys together, before any RPC call. */
export const ACTION_POSTS_PER_MINUTE_ALL = 60;

export const ACTION_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "access-control-expose-headers": "X-Action-Version, X-Blockchain-Ids",
  "x-action-version": ACTION_VERSION,
  "x-blockchain-ids": DEVNET_CHAIN,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...ACTION_HEADERS, "content-type": "application/json" },
  });
const fail = (status: number, message: string) => json({ message }, status);

export const actionPreflight = () => new Response(null, { status: 204, headers: ACTION_HEADERS });

export function actionsJson(): Response {
  return json({
    rules: [
      { pathPattern: "/play/vault/*", apiPath: "/api/v1/actions/vault/*" },
      { pathPattern: "/api/v1/actions/**", apiPath: "/api/v1/actions/**" },
    ],
  });
}

const blinkBuyOn = (env: Pick<Env, "FEATURE_BLINK_BUY">) => env.FEATURE_BLINK_BUY === "on";
const ip = (c: Context<AppBindings>) => c.req.header("cf-connecting-ip") ?? "local";

interface OpenRound {
  address: string;
  round_id: number;
  state: number;
  lock_ts: number | null;
  legs: string;
  stake: number;
}

async function roundFor(env: Env, roundId: string): Promise<OpenRound | null> {
  if (!/^\d{1,12}$/.test(roundId)) return null;
  return env.DB.prepare(
    `SELECT r.address, r.round_id, r.state, r.lock_ts, p.legs, p.stake FROM rounds r JOIN pools p ON p.address = r.pool
     WHERE r.pool = ? AND r.round_id = ?`,
  )
    .bind(CRYPTO_POOL, Number(roundId))
    .first<OpenRound>();
}

const isOpen = (r: OpenRound) =>
  r.state === 0 &&
  r.lock_ts !== null &&
  r.lock_ts > Math.floor(Date.now() / 1000) + LOCK_MARGIN_SECS;

/** The ticket being tailed (`?t=`): its owner becomes the poster, its picks are copied. */
async function tailOf(env: Env, ticket: string | undefined, roundId: number) {
  if (!ticket || !isAddress(ticket)) return null;
  return env.DB.prepare(
    `SELECT t.owner, t.picks FROM tickets t JOIN rounds r ON r.address = t.round
     WHERE t.address = ? AND r.pool = ? AND r.round_id = ? AND t.entry_slot IS NOT NULL`,
  )
    .bind(ticket, CRYPTO_POOL, roundId)
    .first<{ owner: string; picks: number }>();
}

const labelsOf = (legs: string): string[] => {
  try {
    return (JSON.parse(legs) as { label: string }[]).map((l) => l.label).slice(0, 5);
  } catch {
    return [];
  }
};

/**
 * The Blink's transaction must pass the same rules as a relayed one and be for the account that
 * asked. Throws when it doesn't (a bug or a tampered build), so nothing unsafe gets co-signed.
 */
export function assertSafeActionTx(b64: string, relayer: string, account: string) {
  const { tx, message } = decodeWireTransaction(b64);
  const check = checkRelayTx(message, address(relayer));
  if (check.problem) throw new ApiException("bad_request", check.problem);
  if (check.owner !== account)
    throw new ApiException("bad_request", "ticket owner must be the account");
  return tx;
}

/** Blink reservations older than this are settled by the sweep (a transaction lives about 90 s). */
export const RESERVATION_SETTLE_SECS = 600;
/** Each settled row is a D1 delete and maybe a Durable Object call, so a tick stays well inside the cron budget. */
const SWEEP_BATCH = 5;

/**
 * Charge the daily Blink count for this account in this vault, once. It is charged when the ticket
 * is built (the relayer pays only if it lands, but nothing tells us a wallet signed), so
 * `sweepBlinkReservations` gives it back later if no ticket landed. Asking again for the same
 * vault is free; the per-minute limits still apply.
 */
async function reserveBuy(env: Env, rpc: Rpc, hot: Address, round: OpenRound, account: string) {
  const row = await env.DB.prepare(
    "INSERT INTO blink_reservations (round, account, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING round",
  )
    .bind(round.address, account, Math.floor(Date.now() / 1000))
    .first();
  if (!row) return;
  try {
    await guardSpend(env, rpc, hot, "blink");
  } catch (err) {
    await env.DB.prepare("DELETE FROM blink_reservations WHERE round = ? AND account = ?")
      .bind(round.address, account)
      .run();
    throw err;
  }
}

/**
 * Cron: settle reservations old enough that the transaction can no longer land. A ticket in the
 * read model means the buy happened and the charge stays; none means it was never signed, so the
 * budget gets its count back. The row is deleted first, so a repeat run refunds at most once.
 */
export async function sweepBlinkReservations(env: Env): Promise<number> {
  const cutoff = Math.floor(Date.now() / 1000) - RESERVATION_SETTLE_SECS;
  const due = await env.DB.prepare(
    `SELECT b.round, b.account, EXISTS (SELECT 1 FROM tickets t WHERE t.round = b.round AND t.owner = b.account) AS landed
     FROM blink_reservations b WHERE b.created_at < ? ORDER BY b.created_at LIMIT ?`,
  )
    .bind(cutoff, SWEEP_BATCH)
    .all<{ round: string; account: string; landed: number }>();
  let refunded = 0;
  for (const r of due.results ?? []) {
    const gone = await env.DB.prepare(
      "DELETE FROM blink_reservations WHERE round = ? AND account = ? RETURNING round",
    )
      .bind(r.round, r.account)
      .first();
    if (gone && !r.landed) {
      await refundLimit(env, "budget:blink");
      refunded++;
    }
  }
  return refunded;
}

/** Cron job (flag-gated): every 10 minutes, off the tick the referrals job uses. */
export const blinkSweepJob: Job = {
  name: "blink-sweep",
  // Minute 5 of every ten: a minute no other job in docs/adr/0019 uses. A missed one waits for the next.
  due: (minute: number) => minute % 10 === 5,
  async run(env: Env): Promise<void> {
    if (env.FEATURE_BLINK_BUY !== "on") return;
    await sweepBlinkReservations(env);
  },
};

export const actionRoutes = new Hono<AppBindings>();

actionRoutes.use("/actions/*", async (c, next) => {
  if (c.env.FEATURE_SHARE !== "on") return fail(404, "Not found");
  if (c.req.method === "OPTIONS") return actionPreflight();
  await next();
});

// Hono catches a handler's throw itself and never lets it reach a try/catch around next(), so
// errors are turned into the Actions shape ({message} plus the CORS headers a wallet needs) here.
actionRoutes.onError((err) => {
  if (err instanceof ApiException) {
    const status =
      err.code === "rate_limited" ? 429 : err.code === "upstream_unavailable" ? 503 : 400;
    const res = fail(status, err.message);
    const retry = err.headers?.["retry-after"];
    if (retry) res.headers.set("retry-after", retry);
    return res;
  }
  log("error", "action failed", { err: String(err) });
  return fail(500, "Something went wrong, try again");
});

actionRoutes.get("/actions/vault/:roundId", async (c) => {
  const origin = new URL(c.req.url).origin;
  const roundId = c.req.param("roundId");
  const round = await roundFor(c.env, roundId);
  if (!round) return fail(404, "Unknown vault");
  const model = await modelFor(c.env, `vault/${roundId}`);
  const icon = model ? (await cardRef(origin, `vault/${roundId}`, model)).url : `${origin}/og.png`;
  const self = `/api/v1/actions/vault/${round.round_id}`;
  const open = isOpen(round);
  const tail = await tailOf(c.env, c.req.query("t"), round.round_id);
  const t = tail ? `&t=${c.req.query("t")}` : "";
  const links: unknown[] = [
    { type: "external-link", label: "Open in Safecrack", href: `${self}?go=app${t}` },
  ];
  if (open && blinkBuyOn(c.env)) {
    const labels = labelsOf(round.legs);
    if (tail) {
      links.unshift({
        type: "transaction",
        label: "Tail this ticket (5 play-USDC)",
        href: `${self}?tail=${c.req.query("t")}`,
      });
    }
    links.push({
      type: "transaction",
      label: "Buy a ticket (5 play-USDC)",
      href: `${self}?${labels.map((_, i) => `l${i}={l${i}}`).join("&")}`,
      parameters: labels.map((label, i) => ({
        type: "select",
        name: `l${i}`,
        label,
        required: true,
        options: [
          { label: "YES", value: "1" },
          { label: "NO", value: "0" },
        ],
      })),
    });
  }
  return json({
    type: "action",
    icon,
    title: `Safecrack vault #${round.round_id}`,
    description: open
      ? "Five yes-or-no calls on SOL and BTC. All five right splits the pot. Devnet play money."
      : "This vault is closed for tickets. Open Safecrack for the next one.",
    label: open ? "Make your calls" : "Vault closed",
    links: { actions: links },
  });
});

actionRoutes.post("/actions/vault/:roundId", async (c) => {
  const origin = new URL(c.req.url).origin;
  let account: unknown;
  try {
    account = ((await c.req.json()) as { account?: unknown }).account;
  } catch {
    return fail(400, "Send JSON with an account");
  }
  if (typeof account !== "string" || !isAddress(account)) return fail(400, "Invalid account");
  const roundId = c.req.param("roundId");
  const round = await roundFor(c.env, roundId);
  if (!round) return fail(404, "Unknown vault");
  if (c.req.query("go") === "app") {
    const t = c.req.query("t");
    let q = t && isAddress(t) ? `?t=${t}` : "";
    // The app's tail page reads `tail=<owner>-<picks>`, so a tailed ticket carries both. A
    // hidden wallet stays out of the link, the same rule the share sheet follows.
    const tail = t && isAddress(t) ? await tailOf(c.env, t, round.round_id) : null;
    if (tail) {
      const card = (await getProfileCards(c.env, [tail.owner])).get(tail.owner);
      if (card && !card.walletHidden) q += `&tail=${tail.owner}-${tail.picks}`;
    }
    return json({
      type: "external-link",
      externalLink: `${origin}/play/vault/${round.round_id}${q}`,
    });
  }
  if (!blinkBuyOn(c.env)) return fail(403, "Buying from a link is off; open Safecrack to play");
  if (!isOpen(round)) return fail(409, "This vault is closed for tickets");

  let picks = 0;
  let poster: string | null = null;
  const tailTicket = c.req.query("tail");
  if (tailTicket) {
    const tail = await tailOf(c.env, tailTicket, round.round_id);
    if (!tail) return fail(404, "Unknown ticket to tail");
    if (tail.owner === account) return fail(400, "That's your own ticket");
    picks = tail.picks;
    poster = tail.owner;
  } else {
    const n = labelsOf(round.legs).length;
    for (let i = 0; i < n; i++) {
      const v = c.req.query(`l${i}`);
      if (v !== "0" && v !== "1") return fail(400, "Pick YES or NO for every call");
      if (v === "1") picks |= 1 << i;
    }
  }

  await rateLimit(c.env, `action:ip:${ip(c)}`, ACTION_POSTS_PER_IP_PER_MINUTE, 60);
  // Its own keys and budget: a busy link must not use up the game's per-wallet or daily relays.
  await rateLimit(c.env, `blink:${account}`, 6, 60);
  // Every address can ask, so rotating IPs and accounts must not flood the shared RPC below.
  await rateLimit(
    c.env,
    "blink:all",
    ACTION_POSTS_PER_MINUTE_ALL,
    60,
    "Too many tickets right now, try again in a minute",
  );
  const rpc = getRpc(c.env);
  const hot = await getHotKey(c.env);
  const balance = await tokenAmount(rpc, await ownerTokenAccount(address(account)));
  if (balance === null || balance < BigInt(round.stake)) {
    return fail(400, "Not enough play-USDC; get some free in Safecrack first");
  }
  await reserveBuy(c.env, rpc, hot.address, round, account);
  const b64 = await prepareTicketTx(
    {
      owner: address(account),
      roundId: round.round_id,
      picks,
      poster: poster ? address(poster) : null,
    },
    hot.address,
    await latestBlockhash(rpc),
  );
  const tx = await cosign(assertSafeActionTx(b64, hot.address, account), hot);
  return json({
    type: "transaction",
    transaction: getBase64EncodedWireTransaction(tx),
    message: `Ticket for vault #${round.round_id}. The fee is on us.`,
  });
});
