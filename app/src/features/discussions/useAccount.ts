import { useQuery } from "@tanstack/react-query";
import { currentAccount } from "../../lib/auth";

/** The wallet the server session belongs to, or null when signed out (or the build has no server). */
export function useAccount() {
  const q = useQuery({ queryKey: ["discuss-account"], queryFn: () => currentAccount(), staleTime: 60_000 });
  return { account: q.data ?? null, loading: q.isPending };
}
