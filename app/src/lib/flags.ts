// Feature flags for React. Unfinished user-facing work stays behind a flag that is off by
// default, so main is always demoable. Flags in use:
//   wallet-connect   Phantom, Solflare and other Wallet Standard wallets next to the burner
//   wallet-link      link the burner to a connected wallet (signed by both)
//   sign-in          Sign In With Solana with the wallet in use (needs the Worker to serve the app)
//   turnstile        Turnstile check before the faucet (when the Worker enforces it)
//   realtime_vaults  live vault counts over the VaultRoom socket; /state polling stays as the fallback
//   insights         /insights (crowd record, compare, history, exports) and the /vault/:roundId page
//   progression      level chip, /quests challenges, badges and unlock toasts (the Worker also needs FEATURE_PROGRESSION=on)
//   chat             chat rooms: global, assets, vaults (the dock on the vault page, /chat)
//   chat_dms         direct messages and message requests (/messages)
//   chat_groups      private groups (/groups/:id)

import { useSyncExternalStore } from "react";
import { isFlagOn, subscribeFlags } from "./analytics";

export type Flag =
  | "wallet-connect"
  | "wallet-link"
  | "sign-in"
  | "turnstile"
  | "realtime_vaults"
  | "insights"
  | "progression"
  | "chat"
  | "chat_dms"
  | "chat_groups";
export type Flag = "wallet-connect" | "wallet-link" | "sign-in" | "turnstile" | "realtime_vaults" | "insights" | "progression";

export function useFlag(name: Flag): boolean {
  return useSyncExternalStore(subscribeFlags, () => isFlagOn(name));
}
