// Pure helpers for the progression screens: what's new since the player last looked (for the
// unlock toast), time left in a challenge period, and streaks said calmly. No React here.

import { achievementById, type StreakView, type Tier } from "@safecrack/shared/progression";
import type { Progress } from "./api";

/** What this browser has already shown the player, per wallet. */
export interface Seen {
  level: number;
  badges: string[];
}

export interface Unlock {
  key: string;
  kind: "badge" | "level";
  title: string;
  detail: string;
  tier?: Tier;
}

export const seenKey = (wallet: string) => `safecrack.progression.seen.v1.${wallet}`;

export function badgeName(id: string): string {
  const def = achievementById(id);
  if (!def) return id;
  const season = id.split("@")[1];
  return season ? `${def.name} · ${seasonLabel(season)}` : def.name;
}

/** "winter-2026" → "Winter 2026". */
export const seasonLabel = (id: string) =>
  id
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

/**
 * New badges and level-ups since `seen`. The first look at a wallet only records what's there
 * (a returning player isn't greeted by a pile of old badges). Oldest first, levels last.
 */
export function unlocksSince(seen: Seen | null, p: Progress): { seen: Seen; unlocks: Unlock[] } {
  const now: Seen = { level: p.level.level, badges: p.achievements.map((a) => a.id).sort() };
  if (!seen) return { seen: now, unlocks: [] };
  const had = new Set(seen.badges);
  const unlocks: Unlock[] = [...p.achievements]
    .filter((a) => !had.has(a.id))
    .sort((a, b) => a.earnedAt - b.earnedAt || a.id.localeCompare(b.id))
    .map((a) => ({
      key: `badge:${a.id}`,
      kind: "badge",
      title: badgeName(a.id),
      detail: achievementById(a.id)?.description ?? "New badge",
      tier: a.tier,
    }));
  if (p.level.level > seen.level) {
    unlocks.push({
      key: `level:${p.level.level}`,
      kind: "level",
      title: `Level ${p.level.level}`,
      detail: p.level.next ? `${(p.level.next - p.level.xp).toLocaleString("en-US")} XP to the next one` : "The top level",
    });
  }
  // Keep badges the server no longer lists out of `seen`, so a rebuild can't re-toast them later.
  return { seen: { level: Math.max(seen.level, now.level), badges: [...new Set([...seen.badges, ...now.badges])].sort() }, unlocks };
}

/** "3 h 20 min", "2 days", "under a minute". */
export function timeLeft(endsAt: number, nowSecs: number): string {
  const s = Math.max(0, endsAt - nowSecs);
  if (s < 60) return "under a minute";
  const d = Math.floor(s / 86_400);
  if (d >= 2) return `${d} days`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}

/** Streaks in plain, calm words: no warnings, no countdowns to losing something. */
export function streakLines(s: StreakView): { label: string; value: string; note: string }[] {
  const run = s.win.current;
  const days = s.day.current;
  return [
    {
      label: "Good rounds in a row",
      value: String(run),
      note: s.win.best > run ? `Best ${s.win.best}` : run > 0 ? "Your best so far" : "A round with 3 of 5 calls right starts one",
    },
    {
      label: "Days played in a row",
      value: String(days),
      note: [
        s.day.best > days ? `Best ${s.day.best}` : days > 0 ? "Your best so far" : "Play any vault today to start one",
        s.day.freezes > 0 ? "1 rest day saved" : null,
      ]
        .filter(Boolean)
        .join(" · "),
    },
  ];
}

export const stateLabel: Record<string, string> = {
  locked: "Not yet",
  active: "In progress",
  done: "Ready to claim",
  claimed: "Claimed",
  expired: "Ended",
};

/** "d-2026-12-04" → "Fri 4 Dec"; "w-2026-11-30" → "Week of 30 Nov". */
export function periodLabel(key: string): string {
  const date = new Date(`${key.slice(2)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return key;
  const dm = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  if (key.startsWith("w-")) return `Week of ${dm}`;
  return `${date.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" })} ${dm}`;
}
