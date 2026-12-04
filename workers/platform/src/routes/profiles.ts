// Owned by workstream: profiles-stats. Public profiles and profile cards.
//
// A profile read is one D1 query (or none, from the 30 s isolate cache). Cards are many wallets
// in one round trip (src/profiles/cards.ts).
//
// Privacy (docs/research/profile-privacy-public-chains.md): a private profile is a 404 to
// everyone but its owner. A hidden wallet is left out of the profile, by-wallet lookups of it
// are a 404 to others. Tickets stay public on chain either way; the app says so.
//
// FEATURE_PROFILES=off (Worker var) turns every /profiles route into a 404.
import { profileUpdateSchema, type ProfileCard } from "@safecrack/shared";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { requireSession, SESSION_COOKIE } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { cardFor, getProfileCards } from "../profiles/cards";
import { loadSections } from "../profiles/sections";
import {
  canView,
  ensureProfile,
  forget,
  publicProfile,
  type Target,
  targetByHandle,
  targetByWallet,
  updateProfile,
  walletHidden,
} from "../profiles/store";

export const profileRoutes = new Hono<AppBindings>();

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const nowSecs = () => Math.floor(Date.now() / 1000);

profileRoutes.use("/profiles/*", async (c, next) => {
  if (c.env.FEATURE_PROFILES === "off") return errorResponse(c, "not_found", "Route not found");
  await next();
});
profileRoutes.use("/profiles", async (c, next) => {
  if (c.env.FEATURE_PROFILES === "off") return errorResponse(c, "not_found", "Route not found");
  await next();
});

/** Sets c.var.wallet when a valid session cookie is present; never rejects. */
const optionalSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!getCookie(c, SESSION_COOKIE)) return next();
  let inner = false;
  try {
    await requireSession(c, async () => {
      inner = true;
      await next();
    });
  } catch (err) {
    if (!inner && err instanceof ApiException && err.code === "unauthorized") return next();
    throw err;
  }
};

const notFound = () => new ApiException("not_found", "Profile not found");

/** The profile a public route is about, or a 404 when it doesn't exist or isn't visible. */
async function resolve(c: Context<AppBindings>): Promise<Target> {
  const viewer = c.get("wallet");
  const wallet = c.req.param("wallet");
  const handle = c.req.param("handle");
  let t: Target | null = null;
  if (wallet !== undefined) {
    if (!WALLET.test(wallet)) throw new ApiException("bad_request", "Bad wallet address");
    t = await targetByWallet(c.env.DB, wallet);
    // Looking a hidden wallet up by address would undo hiding it.
    if (t && walletHidden(t) && t.wallet !== viewer) t = null;
  } else if (handle !== undefined) {
    t = await targetByHandle(c.env.DB, handle);
  }
  if (!t || !canView(t, viewer)) throw notFound();
  return t;
}

/** The signed-in player's own profile row (created on first use). */
async function self(c: Context<AppBindings>): Promise<Target> {
  const wallet = c.get("wallet") as string;
  const existing = await targetByWallet(c.env.DB, wallet);
  if (existing?.profile) return existing;
  await ensureProfile(c.env.DB, wallet, nowSecs());
  forget(wallet);
  return (await targetByWallet(c.env.DB, wallet)) as Target;
}

async function profileJson(c: Context<AppBindings>, t: Target) {
  const viewer = c.get("wallet");
  return {
    profile: publicProfile(t, viewer),
    sections: await loadSections(c.env, t.wallet, undefined, {
      hideSignatures: walletHidden(t) && t.wallet !== viewer,
    }),
  };
}

/** Public reads: a per-isolate speed bump per IP (no Durable Object hit per read). */
const PUBLIC_READS_PER_MINUTE = 120;
const readLimit: MiddlewareHandler<AppBindings> = async (c, next) => {
  localLimit(
    `profiles:ip:${c.req.header("cf-connecting-ip") ?? "local"}`,
    PUBLIC_READS_PER_MINUTE,
    60,
  );
  await next();
};

describeRoute({
  method: "get",
  path: "/api/v1/profiles/me",
  summary: "Your profile (created on first use)",
  tags: ["profiles"],
  auth: true,
});
profileRoutes.get("/profiles/me", requireSession, async (c) =>
  c.json(await profileJson(c, await self(c))),
);

describeRoute({
  method: "put",
  path: "/api/v1/profiles/me",
  summary: "Edit your profile",
  tags: ["profiles"],
  body: profileUpdateSchema,
  auth: true,
});
profileRoutes.put("/profiles/me", requireSession, jsonBody(profileUpdateSchema), async (c) => {
  const wallet = c.get("wallet") as string;
  await rateLimit(
    c.env,
    `profile-edit:${wallet}`,
    20,
    3600,
    "Too many profile edits, try again later",
  );
  await updateProfile(c.env.DB, wallet, c.req.valid("json"), nowSecs());
  return c.json(await profileJson(c, await self(c)));
});

// --- cards -------------------------------------------------------------------------------------

const CardsQuery = z.object({
  /** Comma-separated wallets, up to 50. */
  wallets: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.string().regex(WALLET, "Bad wallet address")).min(1).max(50)),
});

describeRoute({
  method: "get",
  path: "/api/v1/profiles/cards",
  summary: "Profile cards for up to 50 wallets",
  tags: ["profiles"],
  query: CardsQuery,
});
// Registered before /profiles/:handle so "cards" isn't read as a handle (it's reserved anyway).
profileRoutes.get(
  "/profiles/cards",
  readLimit,
  optionalSession,
  queryParams(CardsQuery),
  async (c) => {
    const viewer = c.get("wallet");
    const found = await getProfileCards(c.env, c.req.valid("query").wallets, viewer);
    const cards: Record<string, ProfileCard> = {};
    for (const [wallet, card] of found) {
      // The caller named the wallet, so a card with a handle would tie a hidden wallet to it.
      cards[wallet] = card.walletHidden && wallet !== viewer ? cardFor(wallet, null) : card;
    }
    return c.json({ cards });
  },
);

for (const base of ["/profiles/by-wallet/:wallet", "/profiles/:handle"]) {
  describeRoute({
    method: "get",
    path: `/api/v1${base.replace(":wallet", "{wallet}").replace(":handle", "{handle}")}`,
    summary: "Public profile",
    tags: ["profiles"],
  });
  profileRoutes.get(base, readLimit, optionalSession, async (c) =>
    c.json(await profileJson(c, await resolve(c))),
  );
}
