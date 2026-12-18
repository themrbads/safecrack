// Owned by workstream: solana-extras. /api/v1/credentials/*, behind FEATURE_CREDENTIALS.
//   GET  /credentials/mine            your achievements and which are claimed (session)
//   GET  /credentials/message         the exact text to sign for one achievement (session)
//   POST /credentials/claim           claim with the signed text (session)
//   GET  /credentials/:mint.json      public metadata (never contains a wallet)
//   GET  /credentials/:mint.svg       small generated badge image
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { realChain } from "./chain";
import {
  type ChainPort,
  claimCredential,
  claimMessage,
  credentialDef,
  isWalletHidden,
  hasEarned,
  CREDENTIALS_PER_DAY,
} from "./credentials";
import { credentialsOn } from "./flags";

export const credentialRoutes = new Hono<AppBindings>();

/** Tests swap this for a fake chain. */
export const chainFactory: { make: (env: AppBindings["Bindings"]) => ChainPort } = {
  make: (env) => realChain(env),
};

const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!credentialsOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  localLimit(`credentials:${c.req.header("cf-connecting-ip") ?? "local"}`, 60, 60);
  await next();
};
credentialRoutes.use("/credentials/*", gate);

const nowSecs = () => Math.floor(Date.now() / 1000);

function fromBase64(s: string): Uint8Array {
  try {
    return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  } catch {
    throw new ApiException("bad_request", "signature is not base64");
  }
}

describeRoute({
  method: "get",
  path: "/api/v1/credentials/mine",
  summary: "Your earned achievements and whether each has a credential",
  tags: ["credentials"],
});
credentialRoutes.get("/credentials/mine", requireSession, async (c) => {
  const wallet = c.get("wallet") as string;
  const rows = await c.env.DB.batch([
    c.env.DB.prepare(
      "SELECT achievement_id, tier, earned_at FROM achievements_earned WHERE wallet = ? ORDER BY earned_at DESC LIMIT 100",
    ).bind(wallet),
    c.env.DB.prepare(
      "SELECT achievement, mint, state, signature FROM credential_claims WHERE wallet = ?",
    ).bind(wallet),
  ]);
  const claims = new Map(
    (
      (rows[1]?.results ?? []) as {
        achievement: string;
        mint: string;
        state: string;
        signature: string | null;
      }[]
    ).map((r) => [r.achievement, r]),
  );
  const items = (
    (rows[0]?.results ?? []) as { achievement_id: string; tier: string; earned_at: number }[]
  ).flatMap((r) => {
    const def = credentialDef(r.achievement_id);
    if (!def) return [];
    const claim = claims.get(r.achievement_id);
    return [
      {
        id: def.id,
        name: def.name,
        description: def.description,
        tier: def.tier,
        kind: def.kind,
        earnedAt: r.earned_at,
        state: claim?.state ?? "unclaimed",
        mint: claim?.state === "minted" ? claim.mint : null,
      },
    ];
  });
  c.header("cache-control", "private, no-store");
  return c.json({
    walletHidden: await isWalletHidden(c.env.DB, wallet),
    dailyCap: CREDENTIALS_PER_DAY,
    items,
  });
});

const MessageQuery = z.object({ achievement: z.string().min(1).max(64) });
describeRoute({
  method: "get",
  path: "/api/v1/credentials/message",
  summary: "The exact text to sign to claim one credential (includes the public-link warning)",
  tags: ["credentials"],
  query: MessageQuery,
});
credentialRoutes.get(
  "/credentials/message",
  requireSession,
  queryParams(MessageQuery),
  async (c) => {
    const wallet = c.get("wallet") as string;
    const { achievement } = c.req.valid("query");
    if (!credentialDef(achievement)) throw new ApiException("bad_request", "Unknown achievement");
    if (!(await hasEarned(c.env.DB, wallet, achievement))) {
      throw new ApiException("forbidden", "You have not earned this achievement");
    }
    const hidden = await isWalletHidden(c.env.DB, wallet);
    const issuedAt = nowSecs();
    c.header("cache-control", "private, no-store");
    return c.json({
      message: claimMessage({ achievement, wallet, issuedAt, hidden }),
      issuedAt,
      walletHidden: hidden,
    });
  },
);

const ClaimBody = z.object({
  achievement: z.string().min(1).max(64),
  issuedAt: z.number().int(),
  /** Base64 ed25519 signature of the text from /credentials/message. */
  signature: z.string().min(80).max(100),
  confirmHidden: z.boolean().default(false),
});
describeRoute({
  method: "post",
  path: "/api/v1/credentials/claim",
  summary:
    "Claim a non-transferable Token-2022 credential (devnet). Needs the player's signature over the claim text",
  tags: ["credentials"],
  body: ClaimBody,
});
credentialRoutes.post("/credentials/claim", requireSession, jsonBody(ClaimBody), async (c) => {
  const wallet = c.get("wallet") as string;
  const body = c.req.valid("json");
  // One claim attempt per wallet every 10 s keeps retries from piling up.
  localLimit(`credentials:claim:${wallet}`, 1, 10);
  const result = await claimCredential(
    { env: c.env, chain: chainFactory.make(c.env) },
    {
      wallet,
      achievement: body.achievement,
      issuedAt: body.issuedAt,
      signature: fromBase64(body.signature),
      confirmHidden: body.confirmHidden,
      origin: new URL(c.req.url).origin,
    },
  );
  return c.json(result);
});

interface MintedRow {
  achievement: string;
}
async function mintedClaim(db: D1Database, mint: string): Promise<MintedRow | null> {
  return db
    .prepare("SELECT achievement FROM credential_claims WHERE mint = ? AND state = 'minted'")
    .bind(mint)
    .first<MintedRow>();
}

credentialRoutes.get("/credentials/:file{[1-9A-HJ-NP-Za-km-z]{32,44}\\.(json|svg)}", async (c) => {
  const file = c.req.param("file");
  const [mint, ext] = file.split(".") as [string, string];
  const claim = await mintedClaim(c.env.DB, mint);
  const def = claim ? credentialDef(claim.achievement) : null;
  if (!claim || !def) return errorResponse(c, "not_found", "No such credential");
  c.header("cache-control", "public, max-age=3600");
  const origin = new URL(c.req.url).origin;
  if (ext === "svg") {
    c.header("content-type", "image/svg+xml; charset=utf-8");
    return c.body(badgeSvg(def.name, def.tier));
  }
  // No wallet, no handle: only what the badge says.
  return c.json({
    name: def.name,
    symbol: "SAFE",
    description: `${def.description} Non-transferable Safecrack credential (devnet).`,
    image: `${origin}/api/v1/credentials/${mint}.svg`,
    external_url: `${origin}/play/`,
    attributes: [
      { trait_type: "Achievement", value: def.id.split("@")[0] },
      { trait_type: "Tier", value: def.tier },
      { trait_type: "Kind", value: def.kind },
    ],
  });
});

const TIER_COLORS: Record<string, string> = {
  bronze: "#b87333",
  silver: "#aab4be",
  gold: "#e7b24a",
};
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
function badgeSvg(name: string, tier: string): string {
  const color = TIER_COLORS[tier] ?? TIER_COLORS.gold;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" role="img" aria-label="${esc(name)}"><rect width="256" height="256" rx="40" fill="#14171c"/><circle cx="128" cy="112" r="64" fill="none" stroke="${color}" stroke-width="12"/><circle cx="128" cy="112" r="8" fill="${color}"/><path d="M128 56v16M128 152v16M72 112h16M168 112h16" stroke="${color}" stroke-width="8" stroke-linecap="round"/><text x="128" y="214" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#e9e6df">${esc(name.slice(0, 26))}</text></svg>`;
}
