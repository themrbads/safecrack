// Owned by workstream: platform-core. The old Railway server (ops/server.mjs), ported:
//   GET  /game/config         program, mint, pool and relayer addresses
//   GET  /game/state[?owner]  pot, rounds, live prices, tailable tickets, your balance
//   POST /game/prepare        unsigned ticket transaction, relayer pays the fee
//   POST /game/faucet         creates the owner's play-USDC account and sends 50 play-USDC
//   POST /game/relay          co-signs a Safecrack `enter` transaction as fee payer and sends it
//   POST /game/feedback       one tester answer, kept in D1
// Request and success bodies are unchanged, so the current app works with ?api=<worker>/api/v1/game.
// These are public, cookie-free endpoints, so CORS is open here (and only here).
import { address } from "@solana/kit";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { getDb, nowSecs, schema } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { deployment, modesOn, poolServed, RELAY_POOLS } from "../lib/game/deployment";
import { runFaucet } from "../lib/game/faucet";
import { afterTicketRelayed } from "../lib/game/hooks";
import { getGameReads } from "../lib/game/reads";
import { guardSpend } from "../lib/game/budget";
import {
  checkRelayTx,
  cosign,
  decodeWireTransaction,
  prepareTicketTx,
  verifyPlayerSignatures,
} from "../lib/game/tickets";
import { log } from "../lib/log";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit, refundLimit, spendBudget } from "../lib/rate-limit";
import { getHotKey } from "../lib/solana/hot-key";
import { getRpc, latestBlockhash, sendSigned } from "../lib/solana/rpc";
import { verifyTurnstile } from "../lib/turnstile";
import { faucetGuard } from "../security/abuse";
import { enforcePlayLimits, reserveTicket } from "../security/play-limits";
import { jsonBody, queryParams, zAddress } from "../lib/validate";

export const RELAY_PER_MINUTE = 6;
export const RELAY_PER_IP_PER_MINUTE = 20;
export const PREPARE_PER_IP_PER_MINUTE = 30;
/** /state?owner= is polled every 4 s by the app; 60 a minute leaves room for a few tabs. */
export const STATE_OWNER_PER_IP_PER_MINUTE = 60;
export const FEEDBACK_PER_IP_PER_HOUR = 10;
export const FEEDBACK_PER_DAY = 500;

const ConfigResponse = z.object({
  cluster: z.string(),
  programId: z.string(),
  mint: z.string(),
  cryptoPool: z.object({ address: z.string(), vault: z.string(), poolId: z.number() }),
  relayer: z.string(),
});
const price = z.object({ price: z.number(), publishTs: z.number() }).nullable();
const roundView = z.object({
  id: z.number(),
  lock: z.number(),
  end: z.number(),
  state: z.number(),
  tickets: z.number(),
  stakes: z.number(),
  pickCounts: z.array(z.number()),
  start: z.array(price),
  endPrices: z.array(price),
  result: z.number().nullable(),
  pot: z.number(),
  winners: z.number(),
  share: z.number(),
  paidScore: z.number(),
  liveMask: z.number().optional(),
});
const ticketView = z.object({
  address: z.string(),
  round: z.string(),
  owner: z.string(),
  picks: z.number(),
  poster: z.string().nullable(),
  roundId: z.number().optional(),
});
const StateQuery = z.object({
  owner: zAddress.optional(),
  pool: zAddress
    .optional()
    .meta({ description: "A live mode vault's pool; default the main pool" }),
});
const StateResponse = z.object({
  now: z.number(),
  programId: z.string(),
  pool: z.object({
    address: z.string(),
    stake: z.number(),
    posterCutBps: z.number(),
    roundSecs: z.number(),
    carry: z.number(),
    roundsWithoutWin: z.number(),
    valveRounds: z.number(),
    priceWindowSecs: z.number(),
    roundsPlayed: z.number(),
    legs: z.array(
      z.object({
        kind: z.number(),
        a: z.number(),
        b: z.number(),
        bps: z.number(),
        label: z.string(),
      }),
    ),
  }),
  feeds: z.object({ SOL: z.string(), BTC: z.string() }),
  assets: z.array(z.string()).optional(),
  prices: z.object({ SOL: price, BTC: price }),
  taking: z.array(roundView),
  running: roundView.nullable(),
  recent: z.array(roundView),
  tickets: z.array(ticketView),
  me: z
    .object({ usdc: z.number(), hasTokenAccount: z.boolean(), openTickets: z.array(ticketView) })
    .optional(),
});
const PrepareBody = z.object({
  pool: zAddress.optional(),
  owner: zAddress,
  roundId: z.number().int().min(0),
  picks: z.number().int().min(0).max(31),
  poster: zAddress.nullish(),
});
const TxResponse = z.object({ tx: z.string().meta({ description: "Base64 legacy transaction" }) });
const FaucetBody = z.object({
  owner: zAddress,
  turnstileToken: z.string().max(4096).optional().meta({
    description: "Turnstile token; required only when the server has Turnstile turned on",
  }),
});
const FaucetResponse = z.object({
  signature: z.string(),
  amount: z.number(),
  confirmed: z.boolean(),
});
const RelayBody = z.object({
  tx: z
    .string()
    .min(1)
    .max(4096)
    .meta({ description: "Base64 legacy transaction signed by the owner" }),
});
const SignatureResponse = z.object({ signature: z.string() });
const FeedbackBody = z.object({
  owner: zAddress,
  rounds: z.coerce.number().catch(0),
  answer: z.string().max(5000).optional(),
});

const ip = (c: { req: { header(n: string): string | undefined } }) =>
  c.req.header("cf-connecting-ip") ?? "local";

export const game = new Hono<AppBindings>();
game.use(
  "/game/*",
  cors({ origin: "*", allowHeaders: ["content-type"], allowMethods: ["GET", "POST"] }),
);

describeRoute({
  method: "get",
  path: "/api/v1/game/config",
  summary: "Program, mint, pool and relayer addresses",
  tags: ["game"],
  response: ConfigResponse,
});
game.get("/game/config", async (c) => {
  const relayer = (await getHotKey(c.env)).address;
  return c.json({ ...deployment, relayer });
});

describeRoute({
  method: "get",
  path: "/api/v1/game/state",
  summary:
    "Pot, rounds, live prices and tailable tickets; with ?owner also that wallet's balance and tickets",
  tags: ["game"],
  query: StateQuery,
  response: StateResponse,
});
game.get("/game/state", queryParams(StateQuery), async (c) => {
  const { owner, pool } = c.req.valid("query");
  if (pool && !poolServed(pool, modesOn(c.env)))
    throw new ApiException("not_found", "No such vault");
  // The shared part is cached; ?owner= costs two RPC reads per call, so it is limited per IP.
  if (owner) localLimit(`state:ip:${ip(c)}`, STATE_OWNER_PER_IP_PER_MINUTE, 60);
  try {
    const reads = getGameReads(c.env);
    return c.json(
      await reads.state(owner ? address(owner) : undefined, pool ? address(pool) : undefined),
    );
  } catch (err) {
    if (err instanceof ApiException) throw err;
    log("warn", "state failed", { requestId: c.get("requestId"), err: String(err) });
    throw new ApiException("upstream_unavailable", "Could not read the chain, try again");
  }
});

describeRoute({
  method: "post",
  path: "/api/v1/game/prepare",
  summary: "Unsigned ticket transaction for the owner to sign; the relayer pays the fee",
  tags: ["game"],
  body: PrepareBody,
  response: TxResponse,
});
game.post("/game/prepare", jsonBody(PrepareBody), async (c) => {
  const body = c.req.valid("json");
  if (body.pool && !poolServed(body.pool, modesOn(c.env)))
    throw new ApiException("not_found", "No such vault");
  const hot = await getHotKey(c.env);
  if (body.owner === hot.address) throw new ApiException("bad_request", "bad owner");
  const rpc = getRpc(c.env);
  await rateLimit(c.env, `prepare:ip:${ip(c)}`, PREPARE_PER_IP_PER_MINUTE, 60);
  await enforcePlayLimits(c.env, body.owner, { ticket: true });
  const blockhash = await latestBlockhash(rpc);
  const tx = await prepareTicketTx(
    {
      pool: body.pool ? address(body.pool) : undefined,
      owner: address(body.owner),
      roundId: body.roundId,
      picks: body.picks,
      poster: body.poster ? address(body.poster) : null,
    },
    hot.address,
    blockhash,
  );
  return c.json({ tx });
});

describeRoute({
  method: "post",
  path: "/api/v1/game/faucet",
  summary: "Send 50 play-USDC to a wallet that is running low (cooldown 10 minutes)",
  tags: ["game"],
  body: FaucetBody,
  response: FaucetResponse,
});
game.post("/game/faucet", jsonBody(FaucetBody), async (c) => {
  const body = c.req.valid("json");
  await verifyTurnstile(c.env, {
    token: body.turnstileToken,
    ip: ip(c),
    hostname: new URL(c.req.url).hostname,
    action: "faucet",
  });
  const hot = await getHotKey(c.env);
  await enforcePlayLimits(c.env, body.owner);
  const guard = await faucetGuard(c.env, body.owner, ip(c));
  try {
    return c.json(await runFaucet(c.env, getRpc(c.env), hot, address(body.owner), ip(c)));
  } catch (err) {
    await guard.undo();
    throw err;
  }
});

describeRoute({
  method: "post",
  path: "/api/v1/game/relay",
  summary: "Co-sign a ticket transaction as fee payer and send it",
  tags: ["game"],
  body: RelayBody,
  response: SignatureResponse,
});
game.post("/game/relay", jsonBody(RelayBody), async (c) => {
  const hot = await getHotKey(c.env);
  const { tx, message } = decodeWireTransaction(c.req.valid("json").tx);
  const check = checkRelayTx(
    message,
    hot.address,
    modesOn(c.env)
      ? RELAY_POOLS
      : new Set([deployment.cryptoPool.address, deployment.sportsPool.address]),
  );
  if (check.problem || !check.owner)
    throw new ApiException("bad_request", check.problem ?? "bad ticket");
  // Signatures first: an unsigned transaction naming someone else must not touch their quota.
  await verifyPlayerSignatures(tx, hot.address);
  await rateLimit(c.env, `relay:${check.owner}`, RELAY_PER_MINUTE, 60);
  await rateLimit(c.env, `relay:ip:${ip(c)}`, RELAY_PER_IP_PER_MINUTE, 60);
  // Play limits (flag): a cool-off or today's limit stops the ticket before it costs anything.
  const giveBackTicket = await reserveTicket(c.env, check.owner);
  const rpc = getRpc(c.env);
  let signature: Awaited<ReturnType<typeof sendSigned>>;
  try {
    await guardSpend(c.env, rpc, hot.address, "relay");
    const signed = await cosign(tx, hot);
    try {
      signature = await sendSigned(rpc, signed, "Ticket");
    } catch (err) {
      // Failed preflight costs the relayer nothing, so it doesn't count against today's budget.
      await refundLimit(c.env, "budget:relay");
      throw err;
    }
  } catch (err) {
    await giveBackTicket();
    throw err;
  }
  log("info", "relayed ticket", { owner: check.owner, signature });
  c.executionCtx.waitUntil(
    afterTicketRelayed(c.env, {
      signature,
      owner: check.owner,
      pool: check.pool as never,
      round: check.round as never,
      ticket: check.ticket as never,
      picks: check.picks ?? 0,
    }),
  );
  return c.json({ signature });
});

describeRoute({
  method: "post",
  path: "/api/v1/game/feedback",
  summary: "One tester answer",
  tags: ["game"],
  body: FeedbackBody,
  response: z.object({ ok: z.literal(true) }),
});
game.post("/game/feedback", jsonBody(FeedbackBody), async (c) => {
  const body = c.req.valid("json");
  const answer = (body.answer ?? "").trim().slice(0, 1000);
  if (!answer) throw new ApiException("bad_request", "empty answer");
  // `owner` is just a claim here, so limits are per IP plus a global cap on D1 writes.
  await rateLimit(c.env, `feedback:ip:${ip(c)}`, FEEDBACK_PER_IP_PER_HOUR, 3600);
  await spendBudget(c.env, "feedback", FEEDBACK_PER_DAY);
  const row = {
    wallet: body.owner,
    rounds: Number(body.rounds) || 0,
    answer,
    createdAt: nowSecs(),
  };
  await getDb(c.env).insert(schema.feedback).values(row);
  log("info", "feedback", { wallet: row.wallet, rounds: row.rounds });
  return c.json({ ok: true as const });
});
