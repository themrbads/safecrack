// Owned by workstream: sdk-webhooks. Webhook endpoints for developers (/api/v1/developer/webhooks/*,
// the signed-in wallet's session cookie, like /developer/keys) and the event poll the SDK uses
// (/api/v1/public/events, an API key). Both answer 404 until FEATURE_WEBHOOKS is "on".
import {
  deriveWebhookSecret,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_LIMITS,
  type WebhookEvent,
  zCreatedEndpoint,
  zCreateEndpoint,
  zDeliveriesQuery,
  zDeliveryView,
  zEndpointView,
  zEventsPage,
  zEventsQuery,
  zTestResult,
  zUpdateEndpoint,
} from "@safecrack/shared/webhooks";
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit, takeLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { publicRoute } from "../public/auth";
import { sendJson } from "../public/respond";
import { getDeveloper } from "../public/store";
import type { PublicBindings } from "../public/types";
import { markDead, QUEUE_BUDGET_KEY, webhooksOn } from "../webhooks/fanout";
import { sendOnce } from "../webhooks/deliver";
import { pollEvents, sandboxPage } from "../webhooks/poll";
import { checkWebhookUrl } from "../webhooks/ssrf";
import {
  createEndpoint,
  deleteEndpoint,
  deliveryView,
  endpointView,
  getDeliveryOwned,
  getEndpoint,
  listDeliveries,
  listEndpoints,
  randomId,
  rotateSecret,
  updateEndpoint,
} from "../webhooks/store";

export const webhooks = new Hono<PublicBindings>();
const nowSecs = () => Math.floor(Date.now() / 1000);

const gate: MiddlewareHandler<PublicBindings> = async (c, next) => {
  if (!webhooksOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
};
webhooks.use("/developer/webhooks/*", gate);
webhooks.use("/developer/webhooks", gate);

const doc = (
  method: "get" | "post" | "patch" | "delete",
  path: string,
  summary: string,
  extra: { body?: z.ZodType; query?: z.ZodObject; response?: z.ZodType } = {},
) =>
  describeRoute({
    method,
    path: `/api/v1/developer/webhooks${path}`,
    summary,
    tags: ["developer"],
    auth: true,
    ...extra,
  });

async function activeDeveloper(c: { env: AppBindings["Bindings"]; get(k: "wallet"): unknown }) {
  const wallet = c.get("wallet") as string;
  const dev = await getDeveloper(c.env, wallet);
  if (!dev) throw new ApiException("not_found", "Register as a developer first");
  if (dev.status !== "active")
    throw new ApiException("forbidden", "This developer account is suspended");
  return wallet;
}

function requireMaster(env: AppBindings["Bindings"]): string {
  if (!env.WEBHOOK_MASTER_SECRET)
    throw new ApiException("upstream_unavailable", "Webhooks are not configured yet");
  return env.WEBHOOK_MASTER_SECRET;
}

function cleanUrl(raw: string): string {
  const r = checkWebhookUrl(raw);
  if (!r.ok) throw new ApiException("bad_request", r.reason, { field: "url" });
  return r.url;
}

const noStore = (c: { header(k: string, v: string): void }) =>
  c.header("cache-control", "private, no-store");

doc("get", "", "Your webhook endpoints", {
  response: z.object({ endpoints: z.array(zEndpointView) }),
});
webhooks.get("/developer/webhooks", requireSession, async (c) => {
  const wallet = await activeDeveloper(c);
  noStore(c);
  return c.json({ endpoints: (await listEndpoints(c.env, wallet)).map(endpointView) });
});

doc("post", "", "Add an endpoint. The response is the only time its signing secret is shown", {
  body: zCreateEndpoint,
  response: zCreatedEndpoint,
});
webhooks.post("/developer/webhooks", requireSession, jsonBody(zCreateEndpoint), async (c) => {
  const wallet = await activeDeveloper(c);
  const master = requireMaster(c.env);
  const body = c.req.valid("json");
  await rateLimit(c.env, `webhooks:create:${wallet}`, 10, 3600);
  const url = cleanUrl(body.url);
  const row = await createEndpoint(
    c.env,
    wallet,
    {
      url,
      events: body.events ?? [...WEBHOOK_EVENT_TYPES],
      description: body.description || null,
    },
    nowSecs(),
  );
  if (!row)
    throw new ApiException(
      "conflict",
      `You can have at most ${WEBHOOK_LIMITS.endpointsPerDeveloper} endpoints`,
    );
  noStore(c);
  return c.json(
    {
      endpoint: endpointView(row),
      secret: await deriveWebhookSecret(master, row.id, row.secret_version),
    },
    201,
  );
});

doc("patch", "/{id}", "Change an endpoint's URL, events or description, or switch it back on", {
  body: zUpdateEndpoint,
  response: z.object({ endpoint: zEndpointView }),
});
webhooks.patch("/developer/webhooks/:id", requireSession, jsonBody(zUpdateEndpoint), async (c) => {
  const wallet = await activeDeveloper(c);
  const id = c.req.param("id");
  const patch = c.req.valid("json");
  if (!(await getEndpoint(c.env, wallet, id)))
    throw new ApiException("not_found", "Endpoint not found");
  await updateEndpoint(c.env, wallet, id, {
    ...patch,
    ...(patch.url !== undefined ? { url: cleanUrl(patch.url) } : {}),
  });
  noStore(c);
  return c.json({ endpoint: endpointView((await getEndpoint(c.env, wallet, id)) as never) });
});

doc("delete", "/{id}", "Remove an endpoint and its delivery log");
webhooks.delete("/developer/webhooks/:id", requireSession, async (c) => {
  const wallet = await activeDeveloper(c);
  if (!(await deleteEndpoint(c.env, wallet, c.req.param("id"))))
    throw new ApiException("not_found", "Endpoint not found");
  return c.body(null, 204);
});

doc("post", "/{id}/rotate", "New signing secret. The old one keeps signing for 24 hours", {
  response: zCreatedEndpoint,
});
webhooks.post("/developer/webhooks/:id/rotate", requireSession, async (c) => {
  const wallet = await activeDeveloper(c);
  const master = requireMaster(c.env);
  await rateLimit(c.env, `webhooks:rotate:${wallet}`, 10, 3600);
  const row = await rotateSecret(c.env, wallet, c.req.param("id"), nowSecs());
  if (!row) throw new ApiException("not_found", "Endpoint not found");
  noStore(c);
  return c.json({
    endpoint: endpointView(row),
    secret: await deriveWebhookSecret(master, row.id, row.secret_version),
  });
});

doc("post", "/{id}/test", "Send a Ping now and show what the endpoint answered", {
  response: zTestResult,
});
webhooks.post("/developer/webhooks/:id/test", requireSession, async (c) => {
  const wallet = await activeDeveloper(c);
  requireMaster(c.env);
  const row = await getEndpoint(c.env, wallet, c.req.param("id"));
  if (!row) throw new ApiException("not_found", "Endpoint not found");
  await rateLimit(c.env, `webhooks:test:${wallet}`, WEBHOOK_LIMITS.testsPerDeveloperPerMinute, 60);
  const now = nowSecs();
  const ping: WebhookEvent = {
    id: `ping_${randomId("")}`,
    type: "Ping",
    version: 1,
    occurredAt: new Date(now * 1000).toISOString(),
    source: "app",
    data: { message: "This is a test from Safecrack" },
  };
  const r = await sendOnce(
    c.env,
    row,
    { eventId: ping.id, eventType: "Ping", body: JSON.stringify(ping), attempt: 1 },
    now,
  );
  noStore(c);
  return c.json({
    ok: r.ok,
    status: r.status,
    ms: r.ms,
    error: r.blocked ? "That URL is no longer allowed" : r.error,
  });
});

doc(
  "get",
  "/{id}/deliveries",
  "The last deliveries to an endpoint (newest first, up to 100 are kept)",
  {
    query: zDeliveriesQuery,
    response: z.object({ data: z.array(zDeliveryView), next: z.string().nullable() }),
  },
);
webhooks.get(
  "/developer/webhooks/:id/deliveries",
  requireSession,
  queryParams(zDeliveriesQuery),
  async (c) => {
    const wallet = await activeDeveloper(c);
    const id = c.req.param("id");
    if (!(await getEndpoint(c.env, wallet, id)))
      throw new ApiException("not_found", "Endpoint not found");
    const q = c.req.valid("query");
    const before = q.cursor && /^\d{1,12}$/.test(q.cursor) ? Number(q.cursor) : undefined;
    const page = await listDeliveries(c.env, id, { limit: q.limit, before, status: q.status });
    noStore(c);
    return c.json({ data: page.rows, next: page.next });
  },
);

doc("post", "/deliveries/{id}/replay", "Send a dead delivery again (20 a day)", {
  response: z.object({ delivery: zDeliveryView }),
});
webhooks.post("/developer/webhooks/deliveries/:id/replay", requireSession, async (c) => {
  const wallet = await activeDeveloper(c);
  const id = c.req.param("id");
  const row = await getDeliveryOwned(c.env, wallet, id);
  if (!row) throw new ApiException("not_found", "Delivery not found");
  if (row.status !== "dead")
    throw new ApiException("conflict", "Only a dead delivery can be replayed");
  const endpoint = await getEndpoint(c.env, wallet, row.endpoint_id);
  if (!endpoint || endpoint.active !== 1)
    throw new ApiException("conflict", "Switch the endpoint on first");
  await rateLimit(
    c.env,
    `webhooks:replay:${wallet}`,
    WEBHOOK_LIMITS.replaysPerDeveloperPerDay,
    86_400,
    "You can replay 20 deliveries a day",
  );
  const { granted } = await takeLimit(
    c.env,
    QUEUE_BUDGET_KEY,
    WEBHOOK_LIMITS.opsPerDelivery,
    WEBHOOK_LIMITS.queueOpsPerDay,
    86_400,
  );
  if (granted < WEBHOOK_LIMITS.opsPerDelivery)
    throw new ApiException(
      "upstream_unavailable",
      "Today's delivery allowance is used up, try tomorrow",
    );
  const now = nowSecs();
  const res = await c.env.DB.prepare(
    `UPDATE webhook_deliveries SET status = 'pending', attempts = 0, reason = NULL, last_error = NULL,
       last_status = NULL, next_at = NULL, updated_at = ? WHERE id = ? AND status = 'dead'`,
  )
    .bind(now, id)
    .run();
  if ((res.meta.changes ?? 0) === 0)
    throw new ApiException("conflict", "Only a dead delivery can be replayed");
  try {
    await c.env.WEBHOOKS.send({ d: id });
  } catch {
    await markDead(c.env, [id], "queue", now);
    throw new ApiException("upstream_unavailable", "Could not queue the delivery, try again");
  }
  const fresh = await getDeliveryOwned(c.env, wallet, id);
  noStore(c);
  return c.json({ delivery: deliveryView(fresh as never) });
});

// ---------------------------------------------------------------------------------------------
// Poll (the SDK's `events.poll`)

webhooks.use(
  "/public/events",
  cors({
    origin: "*",
    allowMethods: ["GET", "HEAD", "OPTIONS"],
    allowHeaders: ["authorization", "x-api-key", "if-none-match", "content-type"],
    exposeHeaders: [
      "etag",
      "ratelimit-limit",
      "ratelimit-remaining",
      "ratelimit-reset",
      "retry-after",
    ],
    maxAge: 86_400,
  }),
);
describeRoute({
  method: "get",
  path: "/api/v1/public/events",
  summary: "Events since a cursor, the same bodies webhooks carry",
  description:
    "Without `after` you get no events and the current cursor. Keep calling with the last `next` until it stops moving. Chain events only; achievements and tournament events are webhook-only for now. Poll no faster than every 20 seconds.",
  tags: ["public"],
  query: zEventsQuery,
  response: zEventsPage,
  example: {
    data: [
      {
        id: "5Kx...:0:VaultSettled",
        type: "VaultSettled",
        version: 1,
        occurredAt: "2026-12-06T12:15:00.000Z",
        source: "chain",
        data: {
          pool: "…",
          roundId: "227",
          resultMask: 21,
          paidScore: 5,
          winners: 0,
          share: "0",
          pot: "25000000",
        },
      },
    ],
    next: "48213",
  },
  publicApi: { scope: "vaults:read" },
});
webhooks.get(
  "/public/events",
  async (c, next) => {
    if (!webhooksOn(c.env)) return errorResponse(c, "not_found", "Route not found");
    await next();
  },
  publicRoute({ scope: "vaults:read", group: "vaults" }),
  queryParams(zEventsQuery),
  async (c) => {
    const q = c.req.valid("query");
    if (c.get("sandbox")) return sendJson(c, sandboxPage(q.after, q.limit), "live");
    return sendJson(c, await pollEvents(c.env, q), "live");
  },
);
