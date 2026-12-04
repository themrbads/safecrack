// Calls to the Worker's progression routes (/api/v1/progress, /quests, /achievements).
// Reading is public by wallet, so a burner player sees their level without signing in;
// claiming a finished challenge needs the session cookie, so the claim signs in first when
// the server says 401. Null base (the old ops server, the GitHub Pages copy): no progression.

import type {
  AchievementDef,
  EarnedAchievement,
  LevelProgress,
  QuestKind,
  QuestPeriod,
  QuestView,
  StreakView,
} from "@safecrack/shared/progression";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export const progressionBase = () => accountBase(API);

export interface Progress {
  wallet: string;
  level: LevelProgress;
  xp: { total: number; fromPlay: number; fromQuests: number };
  streaks: StreakView;
  totals: { rounds: number; tickets: number; calls: number; correct: number; perfect: number };
  records: { bestWinStreak: number; bestDayStreak: number; bestDayCorrect: number };
  achievements: EarnedAchievement[];
  rulesVersion: number;
  updatedAt: number | null;
}

export interface QuestSet {
  periodKey: string;
  endsAt: number;
  quests: QuestView[];
}

export interface Quests {
  signedIn: boolean;
  wallet: string | null;
  canClaim: boolean;
  daily: QuestSet;
  weekly: QuestSet;
  comingSoon: { id: string; kind: QuestKind; period: QuestPeriod; name: string; description: string }[];
  history: { periodKey: string; quests: QuestView[] }[];
}

export type CatalogEntry = AchievementDef & { season?: { id: string; startsAt: number; endsAt: number } };

export interface Achievements {
  catalog: CatalogEntry[];
  earned: EarnedAchievement[];
  wallet: string | null;
}

export interface ClaimResult {
  claimed: boolean;
  alreadyClaimed: boolean;
  xp: number;
  level: number;
}

export class ProgressionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T | null> {
  const base = progressionBase();
  if (!base) return null;
  const r = await fetch(`${base}${path}`, { credentials: "include", ...init });
  // 404 on a GET means the server has progression switched off: show nothing.
  if (r.status === 404 && !init?.method) return null;
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new ProgressionError(errorText(j, r.status), r.status);
  return j as T;
}

export const getProgress = (wallet: string) => call<Progress>(`/progress/${wallet}`);
export const getQuests = (wallet: string) => call<Quests>(`/quests?wallet=${wallet}`);
export const getAchievements = (wallet: string) => call<Achievements>(`/achievements?wallet=${wallet}`);

/** Claim once; a repeat answers `alreadyClaimed` instead of failing. Throws 401 when signed out. */
export async function claimQuest(id: string): Promise<ClaimResult> {
  const r = await call<ClaimResult>(`/quests/${encodeURIComponent(id)}/claim`, { method: "POST" });
  if (!r) throw new ProgressionError("Challenges aren't available on this server", 404);
  return r;
}
