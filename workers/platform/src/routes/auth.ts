// Owned by workstream: platform-core. Wallet sign-in (SIWS) and the session cookie.
//   POST /auth/nonce  {address}                      -> {nonce, input, message}
//   POST /auth/verify {address, message, signature}  -> sets the cookie, {wallet, expiresAt}
//   POST /auth/logout                                -> clears it
//   GET  /me                                         -> the signed-in player
import { address as toAddress } from "@solana/kit";
import { and, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createSession, endSession, pruneExpired, requireSession } from "../auth/session";
import {
  formatSignInMessage,
  parseSignInMessage,
  type SignInInput,
  verifyEd25519,
} from "../auth/siws";
import { getDb, nowSecs, schema } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody, zAddress } from "../lib/validate";

export const NONCE_TTL_SECS = 10 * 60;
/** Accept an issuedAt this far from our clock (Phantom uses ±10 minutes). */
const CLOCK_SKEW_SECS = 10 * 60;
const CHAIN_ID = "devnet";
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
const randomNonce = () =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

function fromBase64(s: string): Uint8Array {
  try {
    return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  } catch {
    throw new ApiException("bad_request", "signature is not base64");
  }
}

export const auth = new Hono<AppBindings>();

describeRoute({
  method: "post",
  path: "/api/v1/auth/nonce",
  summary: "Start a wallet sign-in: a single-use nonce and the SIWS message to sign",
  tags: ["auth"],
  body: NonceBody,
  response: NonceResponse,
});
auth.post("/auth/nonce", jsonBody(NonceBody), async (c) => {
  const { address } = c.req.valid("json");
  await rateLimit(c.env, `nonce:ip:${c.req.header("cf-connecting-ip") ?? "local"}`, 30, 60);
  const url = new URL(c.req.url);
  const now = nowSecs();
  const nonce = randomNonce();
  const input: SignInInput & z.infer<typeof SignInInputSchema> = {
    domain: url.host,
    address,
    statement: STATEMENT,
    uri: url.origin,
    version: "1",
    chainId: CHAIN_ID,
    nonce,
    issuedAt: iso(now),
    expirationTime: iso(now + NONCE_TTL_SECS),
  };
  await getDb(c.env)
    .insert(schema.authNonces)
    .values({
      nonce,
      wallet: address,
      domain: url.host,
      issuedAt: now,
      expiresAt: now + NONCE_TTL_SECS,
      createdAt: now,
    });
  if (Math.random() < 0.02) c.executionCtx.waitUntil(pruneExpired(c.env));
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
  const host = new URL(c.req.url).host;
  const fields = parseSignInMessage(body.message);
  if (!fields) throw new ApiException("bad_request", "Not a sign-in message");
  if (fields.address !== body.address)
    throw new ApiException("unauthorized", "Message is for another wallet");
  if (fields.domain !== host) throw new ApiException("unauthorized", "Message is for another site");
  if (fields.chainId && fields.chainId !== CHAIN_ID && fields.chainId !== `solana:${CHAIN_ID}`) {
    throw new ApiException("unauthorized", "Message is for another network");
  }
  if (!fields.nonce) throw new ApiException("unauthorized", "Message has no nonce");
  const now = nowSecs();
  const issued = secsOf(fields.issuedAt);
  if (!(Math.abs(now - issued) <= CLOCK_SKEW_SECS))
    throw new ApiException("unauthorized", "Message is too old");
  if (fields.expirationTime && !(secsOf(fields.expirationTime) > now)) {
    throw new ApiException("unauthorized", "Sign-in expired, start again");
  }
  if (fields.notBefore && !(secsOf(fields.notBefore) <= now)) {
    throw new ApiException("unauthorized", "Sign-in is not valid yet");
  }

  // Check the signature before spending the nonce, so a forged request can't burn it.
  const signature = fromBase64(body.signature);
  const ok = await verifyEd25519(
    toAddress(body.address),
    signature,
    new TextEncoder().encode(body.message),
  );
  if (!ok) throw new ApiException("unauthorized", "Bad signature");

  // Single statement, so two racing requests can't both use the nonce.
  const db = getDb(c.env);
  const used = await db
    .update(schema.authNonces)
    .set({ usedAt: now })
    .where(
      and(
        eq(schema.authNonces.nonce, fields.nonce),
        eq(schema.authNonces.wallet, body.address),
        eq(schema.authNonces.domain, host),
        isNull(schema.authNonces.usedAt),
        gt(schema.authNonces.expiresAt, now),
      ),
    )
    .returning({ nonce: schema.authNonces.nonce });
  if (used.length !== 1) {
    const row = await db.query.authNonces.findFirst({
      where: eq(schema.authNonces.nonce, fields.nonce),
    });
    const why = !row
      ? "Unknown nonce"
      : row.usedAt
        ? "Nonce already used"
        : "Sign-in expired, start again";
    throw new ApiException("unauthorized", why);
  }
  const expiresAt = await createSession(c, body.address);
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
