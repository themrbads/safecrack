import "./lib/solana/secure-context";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { scheduled } from "./indexer/scheduled";
import type { AppBindings, Env } from "./lib/env";
import { ApiException, errorResponse, handleError } from "./lib/errors";
import { requestLog } from "./lib/log";
import { routes } from "./routes";

export { VaultRoom } from "./realtime/vault-room";
export { RateLimiter } from "./lib/rate-limit";

const app = new Hono<AppBindings>();

app.use("*", requestLog);
app.use(
  "/api/*",
  bodyLimit({
    maxSize: 16 * 1024,
    onError: () => {
      throw new ApiException("bad_request", "Request body too large");
    },
  }),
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

export default {
  fetch: (request, env, ctx) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return app.fetch(request, env, ctx);
    if (request.method === "GET" && isAppRoute(url.pathname) && url.pathname !== "/play/") {
      return env.ASSETS.fetch(new Request(new URL("/play/", url), request));
    }
    return env.ASSETS.fetch(request);
  },
  scheduled,
  // Queue consumer stub. Owned by indexer.
  queue: async (_batch, _env, _ctx) => {},
} satisfies ExportedHandler<Env>;
