// Feature flags for React. Unfinished user-facing work stays behind a flag that is off by
// default, so main is always demoable. Flags in use:
//   wallet-connect   Phantom, Solflare and other Wallet Standard wallets next to the burner
//   wallet-link      link the burner to a connected wallet (signed by both)
//   sign-in          Sign In With Solana with the wallet in use (needs the Worker to serve the app)
//   turnstile        Turnstile check before the faucet (when the Worker enforces it)
//   realtime_vaults  live vault counts over the VaultRoom socket; /state polling stays as the fallback
//   sharing          share sheet (X, Telegram, Discord, share sheet, copy) with card previews
//   referrals        invite links, /r/:code landing, /me/invites (needs the Worker's FEATURE_REFERRALS)

import { useSyncExternalStore } from "react";
import { isFlagOn, subscribeFlags } from "./analytics";

export type Flag = "wallet-connect" | "wallet-link" | "sign-in" | "turnstile" | "realtime_vaults" | "sharing" | "referrals";

export function useFlag(name: Flag): boolean {
  return useSyncExternalStore(subscribeFlags, () => isFlagOn(name));
}
