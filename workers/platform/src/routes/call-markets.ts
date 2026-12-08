// Call markets (docs/adr/0038-call-markets-pm-amm.md): the sponsored relay for PREDICT pm-AMM
// trades on a vault's calls. Behind FEATURE_CALL_MARKETS: both routes answer 404 until it is "on",
// and the app then lets the wallet pay its own fee.
//   GET  /game/calls/config   the relayer that pays call-market fees
//   POST /game/calls/relay    co-signs a player-signed pm-AMM buy or claim as fee payer and sends it
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { guardSpend } from "../lib/game/budget";
import {
  CALL_RELAY_PER_IP_PER_MINUTE,
  CALL_RELAY_PER_MINUTE,
  checkCallRelayTx,
} from "../lib/game/call-markets";
import { cosign, decodeWireTransaction, verifyPlayerSignatures } from "../lib/game/tickets";
import { log } from "../lib/log";
import { describeRoute } from "../lib/openapi";
import { rateLimit, refundLimit } from "../lib/rate-limit";
import { getHotKey } from "../lib/solana/hot-key";
import { getRpc, sendSigned } from "../lib/solana/rpc";
import { jsonBody } from "../lib/validate";

const RelayBody = z.object({
  tx: z
    .string()
    .min(1)
    .max(4096)
    .meta({ description: "Base64 legacy transaction signed by the player" }),
});
const ip = (c: { req: { header(n: string): string | undefined } }) =>
  c.req.header("cf-connecting-ip") ?? "local";
const on = (env: { FEATURE_CALL_MARKETS?: string }) => env.FEATURE_CALL_MARKETS === "on";

export const callMarkets = new Hono<AppBindings>();
callMarkets.use(
  "/game/calls/*",
  cors({ origin: "*", allowHeaders: ["content-type"], allowMethods: ["GET", "POST"] }),
);

describeRoute({
  method: "get",
  path: "/api/v1/game/calls/config",
  summary: "The relayer that pays the fee for call-market trades",
  tags: ["game"],
  response: z.object({ relayer: z.string() }),
});
callMarkets.get("/game/calls/config", async (c) => {
  if (!on(c.env)) throw new ApiException("not_found", "Not found");
  return c.json({ relayer: (await getHotKey(c.env)).address });
});

describeRoute({
  method: "post",
  path: "/api/v1/game/calls/relay",
  summary: "Co-sign a call-market buy or claim as fee payer and send it",
  tags: ["game"],
  body: RelayBody,
  response: z.object({ signature: z.string() }),
});
callMarkets.post("/game/calls/relay", jsonBody(RelayBody), async (c) => {
  if (!on(c.env)) throw new ApiException("not_found", "Not found");
  const hot = await getHotKey(c.env);
  const { tx, message } = decodeWireTransaction(c.req.valid("json").tx);
  const check = checkCallRelayTx(message, hot.address);
  if (check.problem || !check.owner)
    throw new ApiException("bad_request", check.problem ?? "bad trade");
  // Signatures first, so an unsigned transaction naming someone else can't use up their quota.
  await verifyPlayerSignatures(tx, hot.address);
  await rateLimit(c.env, `calls:${check.owner}`, CALL_RELAY_PER_MINUTE, 60);
  await rateLimit(c.env, `calls:ip:${ip(c)}`, CALL_RELAY_PER_IP_PER_MINUTE, 60);
  const rpc = getRpc(c.env);
  await guardSpend(c.env, rpc, hot.address, "relay");
  const signed = await cosign(tx, hot);
  let signature: Awaited<ReturnType<typeof sendSigned>>;
  try {
    signature = await sendSigned(rpc, signed, "Call trade");
  } catch (err) {
    // A failed preflight costs the relayer nothing, so it doesn't count against today's budget.
    await refundLimit(c.env, "budget:relay");
    throw err;
  }
  log("info", "relayed call trade", {
    owner: check.owner,
    market: check.market,
    kind: check.kind,
    signature,
  });
  return c.json({ signature });
});
