// Profile and stats calls to the Worker's /api/v1/profiles (workstream: profiles-stats).
// Same-origin cookie session, like lib/auth. Shapes mirror workers/platform/src/routes/profiles.ts.

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";
import { queryClient } from "../../state/game";

export interface Tally {
  correct: number;
  total: number;
  pct: number | null;
}

export interface Headline {
  vaults: number;
  tickets: number;
  correct: number;
  calls: number;
  accuracy: number | null;
  sol: number | null;
  btc: number | null;
  currentStreak: number;
  bestStreak: number;
  bestRound: { round: string; score: number; payout: string; lockTs: number } | null;
  favouriteMode: string | null;
}

export interface Profile {
  handle: string | null;
  displayName: string | null;
  bio: string | null;
  avatar: string;
  wallet: string | null;
  walletHidden: boolean;
  createdAt: number | null;
  isOwner: boolean;
  headline: Headline | null;
  settings?: {
    walletVisibility: "public" | "hidden";
    profileVisibility: "public" | "private";
    hideFromBoards: boolean;
    handleChangeableAt: number | null;
  };
}

export interface Achievement {
  id: string;
  name: string;
  description?: string;
  earnedAt: number;
  verified: boolean;
  evidence: { signature: string; label?: string }[];
}

export interface Entry {
  id: string;
  name: string;
  at: number;
  result?: string;
}

export interface Sections {
  level: { level: number; xp: number; nextLevelXp: number | null } | null;
  achievements: Achievement[];
  tournaments: Entry[];
  competitions: Entry[];
  communities: Entry[];
  challenges: Entry[];
}

export interface Stats {
  totals: {
    vaults: number;
    tickets: number;
    voided: number;
    calls: number;
    correct: number;
    incorrect: number;
    perfect: number;
    payout: string;
  };
  accuracy: {
    overall: Tally;
    wilson: number;
    byAsset: Record<"SOL" | "BTC" | "pair" | "other", Tally>;
    byMode: Record<string, Tally>;
    byCondition: Record<"calm" | "normal" | "wild", Tally>;
    byHour: Tally[];
  };
  tendencies: { yes: Tally; no: Tally; yesShare: number | null };
  weekly: (Tally & { week: string })[];
  participation: { firstPlayedAt: number | null; lastPlayedAt: number | null; activeWeeks: number; vaultsPerActiveWeek: number | null };
  streak: { current: number; best: number; history: number[] };
  bestRound: Headline["bestRound"];
  consistency: number | null;
  consistencyMinTickets: number;
  favouriteMode: string | null;
  insights: { strengths: string[]; improvements: string[] };
  updatedAt: number;
}

export interface Point {
  t: string;
  value: number | null;
  correct: number;
  calls: number;
}

export interface HistoryItem {
  round: string;
  roundId: string | null;
  lockTs: number | null;
  entryAt: number | null;
  picks: number;
  state: "open" | "settled" | "void";
  resultMask: number | null;
  score: number | null;
  results: boolean[] | null;
  outcome: string;
  payout: string | null;
  ticket: string | null;
  entrySig: string | null;
  claimSig: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly problem?: string,
  ) {
    super(message);
  }
}

const base = () => {
  const b = accountBase(API);
  if (!b) throw new ApiError("Profiles need the Safecrack server, which this build doesn't use", 0);
  return `${b}/profiles`;
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${base()}${path}`, {
    credentials: "include",
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const problem = (j as { error?: { details?: { problem?: string } } }).error?.details?.problem;
    throw new ApiError(errorText(j, r.status), r.status, problem);
  }
  return j as T;
}

/** "me", a wallet address, or a handle → the API path for that profile. */
export function profilePath(who: string): string {
  if (who === "me") return "/me";
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(who)) return `/by-wallet/${who}`;
  return `/${encodeURIComponent(who.toLowerCase())}`;
}

const retry = (n: number, e: Error) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500);

export function useProfile(who: string, enabled = true) {
  return useQuery({
    queryKey: ["profile", who],
    queryFn: () => call<{ profile: Profile; sections: Sections }>(profilePath(who)),
    retry,
    enabled,
    staleTime: 30_000,
  });
}

export function useStats(who: string, enabled = true) {
  return useQuery({
    queryKey: ["profile", who, "stats"],
    queryFn: () => call<{ stats: Stats | null; updatedAt: number | null }>(`${profilePath(who)}/stats`),
    retry,
    enabled,
    staleTime: 60_000,
  });
}

export function useSeries(who: string, metric: "accuracy" | "tickets", period: "day" | "week", enabled = true) {
  return useQuery({
    queryKey: ["profile", who, "series", metric, period],
    queryFn: () => call<{ points: Point[] }>(`${profilePath(who)}/stats/series?metric=${metric}&period=${period}`),
    retry,
    enabled,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

export function useHistory(who: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: ["profile", who, "history"],
    queryFn: ({ pageParam }) =>
      call<{ items: HistoryItem[]; nextCursor: string | null }>(
        `${profilePath(who)}/history?limit=20${pageParam ? `&cursor=${pageParam}` : ""}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry,
    enabled,
  });
}

export type ProfileEdit = Partial<{
  handle: string;
  displayName: string | null;
  bio: string | null;
  avatar: string;
  walletVisibility: "public" | "hidden";
  profileVisibility: "public" | "private";
  hideFromBoards: boolean;
}>;

export function useSaveProfile() {
  return useMutation({
    mutationFn: (edit: ProfileEdit) => call<{ profile: Profile; sections: Sections }>("/me", { method: "PUT", body: JSON.stringify(edit) }),
    onSuccess: (data) => {
      queryClient.setQueryData(["profile", "me"], data);
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
    },
  });
}

/** After sign-in or sign-out, so "me" is fetched again. */
export const refreshProfiles = () => queryClient.invalidateQueries({ queryKey: ["profile"] });
