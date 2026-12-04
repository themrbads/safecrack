import { Hono } from "hono";
import { scheduled } from "./indexer/scheduled";
import { errorResponse } from "./lib/errors";
import type { AppBindings, Env } from "./lib/env";
import { log } from "./lib/log";
import { routes } from "./routes";

export { VaultRoom } from "./realtime/vault-room";

const app = new Hono<AppBindings>();

app.use("*", async (c, next) => {
  c.set("requestId", c.req.header("cf-ray") ?? crypto.randomUUID());
  await next();
});

app.route("/api/v1", routes);

app.notFound((c) => errorResponse(c, "not_found", "Route not found"));
app.onError((err, c) => {
  log("error", "unhandled", { requestId: c.get("requestId"), err: String(err) });
  return errorResponse(c, "internal", "Internal error");
});

export default {
  fetch: (request, env, ctx) => {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    return app.fetch(request, env, ctx);
  },
  scheduled,
  // Queue consumer stub. Owned by indexer.
  queue: async (_batch, _env, _ctx) => {},
} satisfies ExportedHandler<Env>;
