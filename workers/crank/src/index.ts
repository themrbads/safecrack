import "./secure-context";
// safecrack-crank: a Worker with no public API besides two read-only GETs. The work is the loop
// (a Durable Object alarm) and the round Workflows; the cron trigger only makes sure the loop is armed.
import type { Env } from "./env";
import { log } from "./log";
import { shadowBody, statusBody } from "./status";

export { CrankLoop } from "./loop";
export { RoundLifecycle } from "./lifecycle";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET") return json({ error: "read only" }, 405);
    const now = Math.floor(Date.now() / 1000);
    try {
      if (url.pathname === "/status") return json(await statusBody(env, now));
      if (url.pathname === "/shadow") {
        const hours = Number(url.searchParams.get("hours") ?? 24);
        const since = now - Math.min(Math.max(hours, 0.1), 24 * 14) * 3600;
        return json(
          await shadowBody(
            env,
            since,
            Number(url.searchParams.get("limit") ?? 500),
            Number(url.searchParams.get("after") ?? 0),
          ),
        );
      }
    } catch (e) {
      log("error", "status failed", { name: (e as Error)?.name });
      return json({ ok: false, error: "status unavailable" }, 500);
    }
    return json({ error: "not found" }, 404);
  },

  /** Cron, every minute: arm the loop if its alarm is missing (a restart, a deploy, six failed retries). */
  async scheduled(_ev: ScheduledController, env: Env): Promise<void> {
    try {
      const loop = env.CRANK_LOOP.get(env.CRANK_LOOP.idFromName("crank"));
      await loop.ensureAlarm();
    } catch (e) {
      log("error", "ensureAlarm failed", { name: (e as Error)?.name });
    }
  },
} satisfies ExportedHandler<Env>;
