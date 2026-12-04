// Owned by workstream: social-graph. Events-queue consumer (registered in indexer/publish.ts):
// turns chain events into feed activities. Idempotent: every row has a deterministic dedupe key,
// so a redelivered batch adds nothing.
//   WinnerIdentified with a perfect score -> perfect_ticket
//   PrizeClaimed of at least BIG_WIN       -> big_win
//   AchievementUnlocked                    -> achievement
// A winning ticket produces both a claim and a winner event; both use the key
// `ticket:<address>:win`, so the feed shows one card per ticket (perfect wins, it goes first).
// level_up and streak_milestone arrive through recordActivity() from progression.
import { type ActivityInput, LEGS, type SafecrackEvent } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { activityInsert, getPrivacyMany } from "./graph";

/** 50 play-USDC (6 decimals): ten times a ticket. */
export const BIG_WIN = 50_000_000n;

const secs = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export function activitiesFromEvents(events: SafecrackEvent[]): ActivityInput[] {
  const out: ActivityInput[] = [];
  // Winner events first so a perfect ticket takes the shared key before its claim does.
  const ordered = [...events].sort(
    (a, b) => Number(b.type === "WinnerIdentified") - Number(a.type === "WinnerIdentified"),
  );
  for (const e of ordered) {
    const occurredAt = secs(e.occurredAt);
    if (e.type === "WinnerIdentified" && e.data.score >= LEGS) {
      out.push({
        actor: e.data.owner,
        kind: "perfect_ticket",
        ref: { type: "ticket", id: e.data.ticket },
        payload: { pool: e.data.pool, roundId: e.data.roundId, score: e.data.score },
        dedupeKey: `ticket:${e.data.ticket}:win`,
        occurredAt,
      });
    } else if (e.type === "PrizeClaimed" && BigInt(e.data.amount) >= BIG_WIN) {
      out.push({
        actor: e.data.owner,
        kind: "big_win",
        ref: { type: "ticket", id: e.data.ticket },
        payload: { pool: e.data.pool, roundId: e.data.roundId, amount: e.data.amount },
        dedupeKey: `ticket:${e.data.ticket}:win`,
        occurredAt,
      });
    } else if (e.type === "AchievementUnlocked") {
      out.push({
        actor: e.data.user,
        kind: "achievement",
        ref: { type: "achievement", id: e.data.achievementId },
        payload: { achievementId: e.data.achievementId },
        dedupeKey: `${e.id}:achievement`,
        occurredAt,
      });
    }
  }
  return out;
}

export async function socialConsumer(events: SafecrackEvent[], env: Env): Promise<void> {
  const acts = activitiesFromEvents(events);
  if (!acts.length) return;
  const privacy = await getPrivacyMany(
    env,
    acts.map((a) => a.actor),
  );
  const keep = acts.filter((a) => privacy.get(a.actor)?.showActivity !== false);
  if (!keep.length) return;
  // Throws on a D1 error, so the queue retries the batch (inserts are ON CONFLICT DO NOTHING).
  await env.DB.batch(keep.map((a) => activityInsert(env.DB, a)));
}
