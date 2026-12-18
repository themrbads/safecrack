import "./lib/solana/secure-context";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
// Registers the "community" scope policy with moderation's registry at load (contract 5).
import "./communities/policy";
import { handleEmbedRequest } from "./embed/http";
import { withStrictFraming } from "./embed/frame";
import { portalOn } from "./embed/flag";
import { handleQueue, scheduled } from "./indexer";
import { jobs } from "./jobs";
import { CronBudget } from "./lib/cron-budget";
import type { AppBindings, Env } from "./lib/env";
import { ApiException, errorResponse, handleError } from "./lib/errors";
import { log, requestLog } from "./lib/log";
import { runObservedJobs } from "./observability/cron";
import { reportError } from "./observability/report";
import { routes } from "./routes";
import { deliverBatch } from "./webhooks/deliver";
import type { WebhookQueueMessage } from "./webhooks/fanout";
import { shareRoute } from "./share/og";
import { apiHeaders, withSecurityHeaders } from "./security/http";

export { RateLimiter } from "./lib/rate-limit";
export { PushSender } from "./notifications/sender";
export { ChatRoom, VaultRoom } from "./realtime";

const app = new Hono<AppBindings>();

app.use("*", requestLog);
app.use("*", apiHeaders);
const smallBodies = bodyLimit({
  maxSize: 16 * 1024,
  onError: () => {
    throw new ApiException("bad_request", "Request body too large");
  },
});
// /api/v1/internal/* (Helius webhook, indexer admin) carry whole transactions; those routes
// authenticate first and enforce their own byte caps (src/routes/chain.ts).
// POST /api/v1/media (discussion images) caps its own body at 600 KB (src/discussions/media.ts).
app.use("/api/*", (c, next) =>
  c.req.path.startsWith("/api/v1/internal/") ||
  (c.req.method === "POST" && c.req.path === "/api/v1/media") ||
  // Partner logo (raw PNG or WebP, 32 KB): the route checks its own size (src/routes/partners.ts).
  (c.req.method === "PUT" && /^\/api\/v1\/partners\/[^/]+\/logo$/.test(c.req.path))
    ? next()
    : smallBodies(c, next),
);
app.route("/api/v1", routes);

app.notFound((c) => errorResponse(c, "not_found", "Route not found"));
app.onError(handleError);

/** /play/<route> without a file extension is an app route: serve the app shell (/play/index.html). */
export function isAppRoute(pathname: string): boolean {
  if (!pathname.startsWith("/play/")) return false;
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  return !last.includes(".");
}

/**
 * Minute cron: the indexer step, then the job registry (src/jobs.ts). The jobs always run, even
 * when the indexer step throws or there is no RPC_URL.
 */
export async function runCron(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  steps = { indexer: scheduled, jobs: runObservedJobs },
): Promise<void> {
  // One budget for the indexer and every job: they share the invocation's request limits.
  const budget = new CronBudget();
  try {
    await steps.indexer(controller, env, ctx, budget);
  } catch (err) {
    log("error", "cron.indexer_failed", { err: String(err) });
    void reportError(env, ctx, err, { job: "indexer" });
  }
  await steps.jobs(env, ctx, controller.scheduledTime, jobs, budget);
}

/** Everything except the widget's frame page may only be framed by Safecrack itself (ADR 0029). */
async function serve(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const embedded = await handleEmbedRequest(request, env);
  if (embedded) return embedded;
  if (url.pathname.startsWith("/api/")) return app.fetch(request, env, ctx);
  // The developer portal's screens are app routes; with the switch off they do not exist.
  if (/^\/play\/developers(\/|$)/.test(url.pathname) && !portalOn(env)) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  }
  // /og/*, /actions.json and Open Graph tags on share pages (off unless FEATURE_SHARE=on).
  const shared = shareRoute(request, env, ctx);
  if (shared) return shared;
  if (request.method === "GET" && isAppRoute(url.pathname) && url.pathname !== "/play/") {
    return withSecurityHeaders(
      await env.ASSETS.fetch(new Request(new URL("/play/", url), request)),
      env,
      "app",
    );
  }
  return withSecurityHeaders(await env.ASSETS.fetch(request), env, "app");
}

export default {
  fetch: async (request, env, ctx) => {
    const res = await serve(request, env, ctx);
    // The widget's own responses carry their own rules (frame-ancestors *), set in embed/http.ts.
    const url = new URL(request.url);
    const isWidget = url.pathname === "/embed.js" || url.pathname.startsWith("/embed/");
    return isWidget || request.headers.get("upgrade") ? res : withStrictFraming(res);
  },
  scheduled: (controller, env, ctx) => runCron(controller, env, ctx),
  // Events queue consumer. Owned by indexer; consumers register in src/indexer/publish.ts.
  // `safecrack-webhooks[-staging]` is the webhook delivery queue (workstream: sdk-webhooks).
  queue: (batch, env) =>
    /^safecrack-webhooks(-staging)?$/.test(batch.queue)
      ? deliverBatch(batch as MessageBatch<WebhookQueueMessage>, env)
      : handleQueue(batch as MessageBatch<{ events: unknown[] }>, env),
} satisfies ExportedHandler<Env>;
