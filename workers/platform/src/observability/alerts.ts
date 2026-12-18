// Alerts, sent once per change of state (never once a minute). Three kinds, each with its own
// row in `health_alerts`:
//   overall  3 minutes of "down" -> down; 5 minutes of "degraded" -> degraded; 3 clear minutes -> ok
//   burn     the availability error budget burning too fast (fast: 1 h, slow: 6 h; see status.ts)
//   quota    free-tier usage at 70% (warn) or past a shed step (shed)
// Channels, all free (ADR 0035): the in-app inbox and Web Push of every ADMIN_WALLETS wallet
// through notify(), and an optional Discord-style webhook (ALERT_WEBHOOK_URL).
import { notify } from "../notifications/notify";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { adminWallets } from "../safety/sanctions";
import { type Burn, BAD_STATE } from "./status";

export type AlertKey = "overall" | "burn" | "quota";

export interface AlertRow {
  key: AlertKey;
  state: string;
  since: number;
  last_sent: number | null;
}

export interface Change {
  key: AlertKey;
  state: string;
  /** Notify only when the state got worse, got better, or moved between two bad states. */
  message: string;
}

/** `samples` newest first. */
export function overallState(current: string, samples: { state: number }[]): string {
  const last3 = samples.slice(0, 3);
  const last5 = samples.slice(0, 5);
  if (last3.length === 3 && last3.every((s) => s.state >= BAD_STATE)) return "down";
  if (last5.length === 5 && last5.every((s) => s.state >= 1)) {
    return current === "down" ? "down" : "degraded";
  }
  if (last3.length === 3 && last3.every((s) => s.state === 0)) return "ok";
  return current;
}

export const burnAlert = (burn: Burn): string => burn;

export function quotaAlert(level: number): string {
  return level >= 2 ? "shed" : level === 1 ? "warn" : "ok";
}

export interface Inputs {
  current: Partial<Record<AlertKey, string>>;
  samples: { state: number }[];
  /** Only on live minutes (it needs the 6-hour window). */
  burn: Burn | null;
  level: number;
  badComponents: string[];
}

const TEXT: Record<AlertKey, Record<string, string>> = {
  overall: {
    down: "Safecrack is down",
    degraded: "Safecrack is running with problems",
    ok: "Safecrack is back to normal",
  },
  burn: {
    fast: "Downtime is burning this month's error budget fast",
    slow: "Downtime is slowly eating this month's error budget",
    ok: "The error budget is burning at a normal pace again",
  },
  quota: {
    warn: "Free-tier usage passed 70% of a daily limit",
    shed: "Free-tier usage is very high: some background work is paused",
    ok: "Free-tier usage is back under 70%",
  },
};

export function changes(i: Inputs): Change[] {
  const out: Change[] = [];
  const next: [AlertKey, string | null][] = [
    ["overall", overallState(i.current.overall ?? "ok", i.samples)],
    ["burn", i.burn === null ? null : burnAlert(i.burn)],
    ["quota", quotaAlert(i.level)],
  ];
  for (const [key, state] of next) {
    if (state === null) continue;
    const before = i.current[key] ?? "ok";
    if (state === before) continue;
    const base = TEXT[key][state] ?? `${key}: ${state}`;
    const who =
      key === "overall" && state !== "ok" && i.badComponents.length
        ? `: ${i.badComponents.join(", ")}`
        : "";
    out.push({ key, state, message: `${base}${who}` });
  }
  return out;
}

export const ALERT_LINK = "/status";
const MAX_ADMINS = 5;

/** Send one change to every channel. Never throws. */
export async function sendAlert(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  change: Change,
  now: number,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  for (const wallet of [...adminWallets(env)].slice(0, MAX_ADMINS)) {
    tasks.push(
      notify(env, {
        kind: "system",
        to: wallet,
        dedupeKey: `ops:${change.key}:${change.state}:${Math.floor(now / 1000)}`,
        data: { title: "Safecrack status", text: change.message, url: ALERT_LINK },
      }),
    );
  }
  const hook = env.ALERT_WEBHOOK_URL;
  if (hook?.startsWith("https://")) {
    tasks.push(
      fetcher(hook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // `content` is Discord's field, `text` is Slack's; the extra one is ignored.
        body: JSON.stringify({
          content: `Safecrack: ${change.message}`,
          text: `Safecrack: ${change.message}`,
        }),
      }).catch((err) => log("warn", "alert.webhook_failed", { err: String(err) })),
    );
  }
  const all = Promise.allSettled(tasks);
  ctx?.waitUntil(all);
  await all;
}
