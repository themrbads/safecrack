// Leaderboard calls to the Worker (/api/v1/leaderboards, workstream: leaderboards).
// Boards are precomputed by a cron job; the response says when (computedAt) and whether newer
// vaults are still waiting to be counted (stale).

import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export const METRICS = [
  { id: "accuracy", label: "Accuracy", hint: "How sure we are of your hit rate, so a few lucky calls can't top it" },
  { id: "perfect", label: "Perfect", hint: "Tickets with all five calls right" },
  { id: "correct", label: "Correct", hint: "Calls you got right" },
  { id: "volume", label: "Tickets", hint: "Settled tickets" },
  { id: "streak", label: "Streak", hint: "Most vaults in a row with 3 or more right" },
  { id: "improved", label: "Improved", hint: "New players who beat their last period by the most" },
  { id: "tailed", label: "Tailed", hint: "Different players who tailed your own calls" },
] as const;
export type MetricId = (typeof METRICS)[number]["id"];

export const PERIODS = [
  { id: "daily", label: "Today" },
  { id: "weekly", label: "This week" },
  { id: "monthly", label: "This month" },
  { id: "all", label: "All time" },
] as const;
export type PeriodId = (typeof PERIODS)[number]["id"];

export interface BoardRow {
  rank: number;
  /** Null when the player hides their wallet or profile; never use it to find yourself. */
  wallet: string | null;
  handle: string | null;
  displayName: string | null;
  avatar?: string | null;
  /** Profile path (/u/...), or null for a private profile. */
  href: string | null;
  score: number;
  calls: number;
  correct: number;
  accuracy: number | null;
  tickets: number;
  perfect: number;
  streak: number;
}

export interface Totals {
  players: number;
  eligible: number;
  tickets: number;
  calls: number;
  correct: number;
  accuracy: number | null;
}

export interface Board {
  scope: string;
  period: { key: string; kind: string; start: number; end: number };
  metric: MetricId;
  minCalls: number;
  computedAt: number | null;
  stale: boolean;
  totals: Totals;
  items: BoardRow[];
  nextCursor: string | null;
}

export interface ExcludedTail {
  id: number;
  related: string;
  reason: string;
  status: string;
  appealed_at: number | null;
}

export interface MyRank {
  wallet: string;
  rank: number | null;
  score: number | null;
  inTop: boolean;
  approx: boolean;
  beyond?: number;
  outOf?: number;
  calls: number;
  correct: number;
  tickets: number;
  minCalls: number;
  callsNeeded: number;
  /** Tails that don't count toward your rank (they stay on chain and in your stats). */
  excludedTails?: ExcludedTail[];
}

/** ".../api/v1" when the app talks to the Worker; null for the old round server (no boards). */
export const boardBase = () => accountBase(API);

export async function fetchBoard(scope: string, period: PeriodId | string, metric: MetricId, base = boardBase()): Promise<Board> {
  if (!base) throw new Error("Leaderboards need the Safecrack server");
  const r = await fetch(`${base}/leaderboards/${encodeURIComponent(scope)}/${encodeURIComponent(period)}?metric=${metric}&limit=100`);
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as Board;
}

/** Your rank, or null when you aren't signed in (the call needs the session cookie). */
export async function fetchMyRank(scope: string, period: PeriodId | string, metric: MetricId, base = boardBase()): Promise<MyRank | null> {
  if (!base) return null;
  const r = await fetch(`${base}/leaderboards/${encodeURIComponent(scope)}/${encodeURIComponent(period)}/me?metric=${metric}`, {
    credentials: "include",
  });
  if (r.status === 401) return null;
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as MyRank;
}

/** Ask a person to look at a tail that was left out of your rank. */
export async function appealFlag(id: number, note: string, base = boardBase()): Promise<void> {
  if (!base) throw new Error("Leaderboards need the Safecrack server");
  const r = await fetch(`${base}/leaderboards/flags/${id}/appeal`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ note }),
  });
  if (!r.ok) throw new Error(errorText(await r.json().catch(() => ({})), r.status));
}

/** "just now", "2 minutes ago", "3 hours ago". */
export function updatedAgo(computedAt: number, nowMs = Date.now()): string {
  const secs = Math.max(0, Math.floor(nowMs / 1000) - computedAt);
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? "" : "s"} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** What the score column shows for a metric. */
export function scoreText(metric: MetricId, row: Pick<BoardRow, "score" | "accuracy">): string {
  if (metric === "accuracy") return row.accuracy == null ? "–" : `${Math.round(row.accuracy * 100)}%`;
  if (metric === "improved") return `+${Math.round(row.score * 100)} pts`;
  return String(Math.round(row.score));
}
