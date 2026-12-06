// The wallet the server's session cookie names, or null when signed out (or no server sign-in).
import { useQuery } from "@tanstack/react-query";
import { API } from "../../lib/api";
import { accountBase, currentAccount } from "../../lib/auth";

export function useAccount(): string | null {
  const q = useQuery({
    queryKey: ["insights", "account"],
    queryFn: () => currentAccount(accountBase(API)),
    enabled: !!accountBase(API),
    staleTime: 60_000,
  });
  return q.data ?? null;
}
