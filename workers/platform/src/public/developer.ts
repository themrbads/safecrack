// Owned by workstream: public-api. /api/v1/developer/*: register, keys, usage. These use the
// signed-in wallet's session cookie (not an API key); the portal screens belong to embed-portal.
import {
  zApiKey,
  zCreatedKey,
  zCreateKey,
  zDeveloper,
  zRegisterDeveloper,
  zRotateKey,
  zUsage,
  zUsageQuery,
  TIERS,
} from "@safecrack/shared/public-api";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit, spendBudget } from "../lib/rate-limit";
import { verifyTurnstile } from "../lib/turnstile";
import { jsonBody, queryParams } from "../lib/validate";
import { publicApiOn } from "./flag";
import {
  createKey,
  type DeveloperRow,
  getDeveloper,
  getKey,
  listKeys,
  registerDeveloper,
  revokeKey,
  setTier,
  usageFor,
} from "./store";

export const developer = new Hono<AppBindings>();

/** Sign-ups (a developer row, a key) any day for everyone: about 3 D1 writes each, under 10% of 100k. */
export const SIGNUPS_PER_DAY = 2_000;
const KEY_ACTIONS_PER_WALLET_PER_HOUR = 10;
const REGISTER_PER_IP_PER_HOUR = 5;

const ip = (c: { req: { header(n: string): string | undefined } }) =>
  c.req.header("cf-connecting-ip") ?? "local";
const nowSecs = () => Math.floor(Date.now() / 1000);

const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!publicApiOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
};
developer.use("/developer/*", gate);

const doc = (
  method: "get" | "post" | "delete",
  path: string,
  summary: string,
  extra: { body?: z.ZodType; query?: z.ZodObject; response?: z.ZodType } = {},
) =>
  describeRoute({
    method,
    path: `/api/v1/developer${path}`,
    summary,
    tags: ["developer"],
    auth: true,
    ...extra,
  });

async function activeDeveloper(c: {
  env: AppBindings["Bindings"];
  get(k: "wallet"): string | undefined;
}) {
  const wallet = c.get("wallet") as string;
  const dev = await getDeveloper(c.env, wallet);
  if (!dev) throw new ApiException("not_found", "Register as a developer first");
  if (dev.status !== "active")
    throw new ApiException("forbidden", "This developer account is suspended");
  return { wallet, dev };
}

const devView = (d: DeveloperRow) =>
  zDeveloper.parse({
    name: d.name,
    contact: d.contact,
    status: d.status,
    acceptedTermsAt: d.accepted_terms_at,
  });

doc("post", "/register", "Register the signed-in wallet as a developer (needs the human check)", {
  body: zRegisterDeveloper,
  response: z.object({ developer: zDeveloper }),
});
developer.post("/developer/register", requireSession, jsonBody(zRegisterDeveloper), async (c) => {
  const wallet = c.get("wallet") as string;
  const body = c.req.valid("json");
  const existing = await getDeveloper(c.env, wallet);
  if (existing) return c.json({ developer: devView(existing) });
  await rateLimit(c.env, `dev:register:${ip(c)}`, REGISTER_PER_IP_PER_HOUR, 3600);
  await verifyTurnstile(c.env, {
    token: body.turnstileToken,
    ip: ip(c),
    hostname: new URL(c.req.url).hostname,
    action: "developer_register",
  });
  await spendBudget(c.env, "public-api-signups", SIGNUPS_PER_DAY);
  const { developer: dev, created } = await registerDeveloper(c.env, wallet, body, nowSecs());
  return c.json({ developer: devView(dev) }, created ? 201 : 200);
});

doc("get", "/me", "Your developer account", { response: z.object({ developer: zDeveloper }) });
developer.get("/developer/me", requireSession, async (c) => {
  const { dev } = await activeDeveloper(c);
  return c.json({ developer: devView(dev) });
});

doc("get", "/keys", "Your keys (prefix only; a key is shown once, when it is made)", {
  response: z.object({ keys: z.array(zApiKey) }),
});
developer.get("/developer/keys", requireSession, async (c) => {
  const { wallet } = await activeDeveloper(c);
  c.header("cache-control", "private, no-store");
  return c.json({ keys: await listKeys(c.env, wallet) });
});

doc("post", "/keys", "Make a key. The response is the only time the whole key is shown", {
  body: zCreateKey,
  response: zCreatedKey,
});
developer.post("/developer/keys", requireSession, jsonBody(zCreateKey), async (c) => {
  const { wallet } = await activeDeveloper(c);
  const body = c.req.valid("json");
  await rateLimit(c.env, `dev:keys:${wallet}`, KEY_ACTIONS_PER_WALLET_PER_HOUR, 3600);
  const made = await createKey(c.env, wallet, body, nowSecs(), () =>
    spendBudget(c.env, "public-api-signups", SIGNUPS_PER_DAY),
  );
  c.header("cache-control", "private, no-store");
  return c.json(made, 201);
});

doc("post", "/keys/{id}/rotate", "Make a replacement key; the old one works for a grace period", {
  body: zRotateKey,
  response: zCreatedKey,
});
developer.post("/developer/keys/:id/rotate", requireSession, jsonBody(zRotateKey), async (c) => {
  const { wallet } = await activeDeveloper(c);
  const id = c.req.param("id");
  const { graceHours } = c.req.valid("json");
  const old = await getKey(c.env, wallet, id);
  if (!old || old.revokedAt !== null) throw new ApiException("not_found", "Key not found");
  await rateLimit(c.env, `dev:keys:${wallet}`, KEY_ACTIONS_PER_WALLET_PER_HOUR, 3600);
  const now = nowSecs();
  await revokeKey(c.env, wallet, id, now + graceHours * 3600);
  try {
    // The old key is in its grace period and still counts toward the caps, except as the key
    // being replaced; it hands its tier to the new key.
    const made = await createKey(
      c.env,
      wallet,
      { name: old.name, kind: old.kind, scopes: old.scopes, tier: old.tier, replaces: id },
      now,
      () => spendBudget(c.env, "public-api-signups", SIGNUPS_PER_DAY),
    );
    c.header("cache-control", "private, no-store");
    return c.json(made, 201);
  } catch (err) {
    await c.env.DB.prepare("UPDATE api_keys SET revoked_at = NULL WHERE id = ? AND developer = ?")
      .bind(id, wallet)
      .run();
    throw err;
  }
});

doc("delete", "/keys/{id}", "Revoke a key. It stops working within 30 seconds on every server");
developer.delete("/developer/keys/:id", requireSession, async (c) => {
  const { wallet } = await activeDeveloper(c);
  const ok = await revokeKey(c.env, wallet, c.req.param("id"), nowSecs());
  if (!ok) throw new ApiException("not_found", "Key not found or already revoked");
  return c.body(null, 204);
});

doc("get", "/usage", "Calls, errors and throttled calls per key, day and route group", {
  query: zUsageQuery,
  response: zUsage,
});
developer.get("/developer/usage", requireSession, queryParams(zUsageQuery), async (c) => {
  const { wallet } = await activeDeveloper(c);
  const { days } = c.req.valid("query");
  const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  c.header("cache-control", "private, no-store");
  return c.json({ days, rows: await usageFor(c.env, wallet, from) });
});

// A partner key lifts the limits (600 a minute, 100,000 a day). Only a site admin sets it.
const zTier = z.object({
  tier: z.enum(TIERS.filter((t) => t !== "sandbox") as ["free", "partner"]),
});
doc("post", "/admin/keys/{id}/tier", "Set a live key's tier (site admins only)", { body: zTier });
developer.post("/developer/admin/keys/:id/tier", requireSession, jsonBody(zTier), async (c) => {
  const admins = new Set((c.env.ADMIN_WALLETS ?? "").split(/[\s,]+/).filter(Boolean));
  if (!admins.has(c.get("wallet") as string))
    throw new ApiException("not_found", "Route not found");
  const ok = await setTier(c.env, c.req.param("id"), c.req.valid("json").tier);
  if (!ok) throw new ApiException("not_found", "Key not found");
  return c.json({ ok: true });
});
