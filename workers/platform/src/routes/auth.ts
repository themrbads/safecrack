// Owned by workstream: platform-core. Wallet sign-in (SIWS) and the session cookie.
//   POST /auth/nonce  {address}                      -> {nonce, input, message} (stateless)
//   POST /auth/verify {address, message, signature}  -> sets the cookie, {wallet, expiresAt}
//   POST /auth/logout                                -> clears it
//   GET  /me                                         -> the signed-in player
import { address as toAddress } from "@solana/kit";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { checkNonce, makeNonce } from "../auth/nonce";
import { checkWithEither } from "../security/rotation";
import { createSession, endSession, pruneExpired, requireSession } from "../auth/session";
import { formatSignInMessage, parseSignInMessage, verifyEd25519 } from "../auth/siws";
import { getDb, nowSecs, schema } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit, spendBudget } from "../lib/rate-limit";
import { jsonBody, zAddress } from "../lib/validate";

export const NONCE_TTL_SECS = 10 * 60;
/** Accept an issuedAt this far from our clock (Phantom uses ±10 minutes). */
const CLOCK_SKEW_SECS = 10 * 60;
const CHAIN_ID = "devnet";
export const SIGNIN_PER_IP_PER_MINUTE = 10;
export const SIGNINS_PER_DAY = 5_000;
const STATEMENT = "Sign in to Safecrack. This does not send a transaction or cost anything.";

const NonceBody = z.object({ address: zAddress });
const SignInInputSchema = z.object({
  domain: z.string(),
  address: z.string(),
  statement: z.string(),
  uri: z.string(),
  version: z.string(),
  chainId: z.string(),
  nonce: z.string(),
  issuedAt: z.string(),
  expirationTime: z.string(),
});
const NonceResponse = z.object({
  nonce: z.string(),
  input: SignInInputSchema.meta({
    description: "Pass to wallet.signIn (Wallet Standard solana:signIn)",
  }),
  message: z.string().meta({ description: "Or sign these exact UTF-8 bytes with signMessage" }),
});
const VerifyBody = z.object({
  address: zAddress,
  message: z.string().min(1).max(2000).meta({ description: "The signed SIWS text (UTF-8)" }),
  signature: z
    .string()
    .min(1)
    .max(200)
    .meta({ description: "Base64 ed25519 signature (64 bytes)" }),
});
const SessionResponse = z.object({ wallet: z.string(), expiresAt: z.number().int() });
const MeResponse = z.object({
  wallet: z.string(),
  createdAt: z.number().int(),
  lastSeen: z.number().int(),
});

const iso = (secs: number) => new Date(secs * 1000).toISOString();
const secsOf = (s: string | undefined) => (s ? Math.floor(Date.parse(s) / 1000) : Number.NaN);

function fromBase64(s: string): Uint8Array {
  try {
    return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  } catch {
    throw new ApiException("bad_request", "signature is not base64");
  }
}

export const auth = new Hono<AppBindings>();

/** What we ask every wallet to sign; /auth/verify accepts only this exact text. */
function canonicalInput(
  host: string,
  origin: string,
  f: { address: string; nonce: string; issuedAt: string; expirationTime: string },
): z.infer<typeof SignInInputSchema> {
  return {
    domain: host,
    address: f.address,
    statement: STATEMENT,
    uri: origin,
    version: "1",
    chainId: CHAIN_ID,
    nonce: f.nonce,
    issuedAt: f.issuedAt,
    expirationTime: f.expirationTime,
  };
}

describeRoute({
  method: "post",
  path: "/api/v1/auth/nonce",
  summary: "Start a wallet sign-in: a single-use nonce and the SIWS message to sign",
  tags: ["auth"],
  body: NonceBody,
  response: NonceResponse,
});
// No D1 write and no Durable Object call: the nonce is an HMAC, so this costs only CPU.
auth.post("/auth/nonce", jsonBody(NonceBody), async (c) => {
  const { address } = c.req.valid("json");
  const url = new URL(c.req.url);
  const now = nowSecs();
  const fields = {
    address,
    domain: url.host,
    uri: url.origin,
    issuedAt: iso(now),
    expirationTime: iso(now + NONCE_TTL_SECS),
  };
  const nonce = await makeNonce(c.env.NONCE_SECRET, fields);
  const input = canonicalInput(url.host, url.origin, { ...fields, nonce });
  return c.json({ nonce, input, message: formatSignInMessage(input) });
});

describeRoute({
  method: "post",
  path: "/api/v1/auth/verify",
  summary: "Finish sign-in: check the signed SIWS message and set the session cookie",
  tags: ["auth"],
  body: VerifyBody,
  response: SessionResponse,
});
auth.post("/auth/verify", jsonBody(VerifyBody), async (c) => {
  const body = c.req.valid("json");
  const url = new URL(c.req.url);
  const host = url.host;
  const fields = parseSignInMessage(body.message);
  if (!fields) throw new ApiException("bad_request", "Not a sign-in message");
  if (fields.address !== body.address)
    throw new ApiException("unauthorized", "Message is for another wallet");
  if (fields.domain !== host) throw new ApiException("unauthorized", "Message is for another site");
  const { nonce, issuedAt, expirationTime } = fields;
  if (!nonce || !issuedAt || !expirationTime) {
    throw new ApiException("unauthorized", "Message is not the one we asked you to sign");
  }
  // Rebuild the message from our own fields: statement, URI, chain, resources etc. can't be
  // changed by the client, and nothing extra can ride along.
  const canonical = formatSignInMessage(
    canonicalInput(host, url.origin, {
      address: body.address,
      nonce,
      issuedAt,
      expirationTime,
    }),
  );
  if (body.message !== canonical) {
    throw new ApiException("unauthorized", "Message is not the one we asked you to sign");
  }
  const issued = { address: body.address, domain: host, uri: url.origin, issuedAt, expirationTime };
  if (
    !(await checkWithEither(c.env.NONCE_SECRET, c.env.NONCE_SECRET_PREVIOUS, (secret) =>
      checkNonce(secret, nonce, issued),
    ))
  ) {
    throw new ApiException("unauthorized", "Unknown nonce");
  }
  const now = nowSecs();
  const expires = secsOf(expirationTime);
  if (!(expires > now)) throw new ApiException("unauthorized", "Sign-in expired, start again");
  if (!(Math.abs(now - secsOf(issuedAt)) <= CLOCK_SKEW_SECS)) {
    throw new ApiException("unauthorized", "Message is too old");
  }

  const signature = fromBase64(body.signature);
  const ok = await verifyEd25519(
    toAddress(body.address),
    signature,
    new TextEncoder().encode(body.message),
  );
  if (!ok) throw new ApiException("unauthorized", "Bad signature");

  // Only signed, unexpired sign-ins we issued get this far. They still write to D1 (nonce,
  // player, session), so cap them per IP and per day.
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  await rateLimit(c.env, `signin:ip:${ip}`, SIGNIN_PER_IP_PER_MINUTE, 60);
  await spendBudget(c.env, "signin", SIGNINS_PER_DAY);

  // The used-nonce row makes it single-use: two racing requests can't both insert it.
  const db = getDb(c.env);
  const used = await db
    .insert(schema.authNonces)
    .values({
      nonce,
      wallet: body.address,
      domain: host,
      issuedAt: secsOf(issuedAt),
      expiresAt: expires,
      usedAt: now,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ nonce: schema.authNonces.nonce });
  if (used.length !== 1) throw new ApiException("unauthorized", "Nonce already used");
  const expiresAt = await createSession(c, body.address);
  if (Math.random() < 0.02) c.executionCtx.waitUntil(pruneExpired(c.env));
  return c.json({ wallet: body.address, expiresAt });
});

describeRoute({
  method: "post",
  path: "/api/v1/auth/logout",
  summary: "End the session and clear the cookie",
  tags: ["auth"],
  response: z.object({ ok: z.literal(true) }),
});
auth.post("/auth/logout", async (c) => {
  await endSession(c);
  return c.json({ ok: true as const });
});

describeRoute({
  method: "get",
  path: "/api/v1/me",
  summary: "The signed-in player",
  tags: ["auth"],
  response: MeResponse,
  auth: true,
});
auth.get("/me", requireSession, async (c) => {
  const wallet = c.get("wallet") as string;
  const player = await getDb(c.env).query.players.findFirst({
    where: eq(schema.players.wallet, wallet),
  });
  if (!player) throw new ApiException("unauthorized", "Sign in first");
  return c.json({ wallet, createdAt: player.createdAt, lastSeen: player.lastSeen });
});
