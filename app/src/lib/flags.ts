// Feature flags for React. Unfinished user-facing work stays behind a flag that is off by
// default, so main is always demoable. Flags in use:
//   wallet-connect   Phantom, Solflare and other Wallet Standard wallets next to the burner
//   wallet-link      link the burner to a connected wallet (signed by both)
//   turnstile        Turnstile check before the faucet (when the Worker enforces it)

import { useSyncExternalStore } from "react";
import { isFlagOn, subscribeFlags } from "./analytics";

export type Flag = "wallet-connect" | "wallet-link" | "turnstile";

export function useFlag(name: Flag): boolean {
  return useSyncExternalStore(subscribeFlags, () => isFlagOn(name));
}
