// TanStack Query hooks for progression. Progress changes only when a vault settles (every
// 15 minutes), so it's fetched every 5 minutes and on focus, and not at all while the tab is hidden.

import { useQuery } from "@tanstack/react-query";
import { queryClient } from "../../state/game";
import { getAchievements, getProgress, getQuests, progressionBase } from "./api";

const MINUTE = 60_000;

export function useProgress(wallet: string, enabled = true) {
  return useQuery({
    queryKey: ["progress", wallet],
    queryFn: () => getProgress(wallet),
    enabled: enabled && !!progressionBase(),
    staleTime: 30_000,
    refetchInterval: 5 * MINUTE,
    refetchIntervalInBackground: false,
  });
}

export function useQuests(wallet: string, enabled = true) {
  return useQuery({
    queryKey: ["quests", wallet],
    queryFn: () => getQuests(wallet),
    enabled: enabled && !!progressionBase(),
    staleTime: 30_000,
    refetchInterval: 5 * MINUTE,
    refetchIntervalInBackground: false,
  });
}

export function useAchievements(wallet: string, enabled = true) {
  return useQuery({
    queryKey: ["achievements", wallet],
    queryFn: () => getAchievements(wallet),
    enabled: enabled && !!progressionBase(),
    staleTime: 5 * MINUTE,
  });
}

/** After a claim: fetch the wallet's progress, challenges and badges again. */
export const refreshProgression = (wallet: string) =>
  Promise.all(["progress", "quests", "achievements"].map((k) => queryClient.invalidateQueries({ queryKey: [k, wallet] })));
