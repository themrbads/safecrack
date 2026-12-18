import { useQuery } from "@tanstack/react-query";
import { getBotsStatus, getMyCredentials, getOracleStatus, extrasBase } from "./api";

export function useOracleStatus() {
  return useQuery({
    queryKey: ["oracle-status"],
    queryFn: getOracleStatus,
    enabled: !!extrasBase(),
    retry: 1,
    // The server reads the feeds every 5 minutes and caches the answer for 15 s.
    staleTime: 15_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

export function useBotsStatus() {
  return useQuery({ queryKey: ["bots-status"], queryFn: getBotsStatus, enabled: !!extrasBase(), staleTime: 60_000, retry: 1 });
}

export function useMyCredentials(owner: string) {
  return useQuery({
    queryKey: ["credentials", owner],
    queryFn: getMyCredentials,
    enabled: !!extrasBase(),
    staleTime: 30_000,
    retry: false,
  });
}
