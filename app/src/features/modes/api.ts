// Owned by workstream: vault-modes. The special-vault list from the Worker (GET /api/v1/modes).
// With the old ops server (no /api/v1) or FEATURE_MODES off (the Worker answers 404) there is nothing
// to list: classic only.

import type { ModeId, ModeSchedule, ModeTheme } from "@safecrack/shared";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

/** One special vault as GET /api/v1/modes returns it (workers/platform/src/modes/registry.ts). */
export interface ModeView {
  id: string;
  mode: ModeId;
  title: string;
  blurb: string;
  theme: ModeTheme;
  schedule: ModeSchedule;
  phase: "live" | "upcoming" | "ended";
  opensAt: number | null;
  closesAt: number | null;
  tag: string | null;
  /** Only when an indexed PotFunded event proves this wallet funded the pot. */
  sponsor: { wallet: string; name: string; url: string | null; funded: string } | null;
  pool: { address: string; stake: string; roundSecs: number; liveCalls: number; pot: string; nextLockAt: number | null };
}

export interface ModeList {
  enabled: boolean;
  now: number;
  items: ModeView[];
}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${accountBase(API)}${path}`);
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as T;
}

export async function fetchModes(): Promise<ModeList> {
  if (!accountBase(API)) return { enabled: false, now: Date.now() / 1000, items: [] };
  const r = await fetch(`${accountBase(API)}/modes`);
  // The Worker answers 404 while FEATURE_MODES is off (and an older Worker has no route): classic only.
  if (r.status === 404) return { enabled: false, now: Date.now() / 1000, items: [] };
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as ModeList;
}

export const fetchMode = (pool: string) => get<ModeView>(`/modes/${encodeURIComponent(pool)}`);

/** "3d 4h", "2h 05m", "12:03": how long until a vault opens or closes. */
export function until(secs: number) {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}
