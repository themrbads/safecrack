// Feature flags for React. Unfinished user-facing work stays behind a flag that is off by
// default, so main is always demoable. Flags in use:
//   wallet-connect   Phantom, Solflare and other Wallet Standard wallets next to the burner
//   wallet-link      link the burner to a connected wallet (signed by both)
//   sign-in          Sign In With Solana with the wallet in use (needs the Worker to serve the app)
//   turnstile        Turnstile check before the faucet (when the Worker enforces it)
//   realtime_vaults  live vault counts over the VaultRoom socket; /state polling stays as the fallback
//   sharing          share sheet (X, Telegram, Discord, share sheet, copy) with card previews
//   referrals        invite links, /r/:code landing, /me/invites (needs the Worker's FEATURE_REFERRALS)
//   notifications    the bell, the inbox (/notifications) and settings (/settings/notifications)
//   web_push         the "Turn on alerts" switch (the Worker has its own FEATURE_PUSH too)
//   communities      discover, community pages, create and manage (needs the Worker; FEATURE_COMMUNITIES there)
//   moderation_tools the /mod console for moderators (the server checks the role again)
//   discussions         the /discuss board (posts, threads, reactions, bookmarks, search)
//   discussions_images  image attach in the discussions composer (needs the Worker's R2 bucket)
//   vault_modes      special vaults: the /modes shelf, mode badges and /modes/:pool (vault-modes)
//   leaderboards     the /leaderboard page and rank chips (the Worker also needs FEATURE_LEADERBOARDS=on)
//   insights         /insights (crowd record, compare, history, exports) and the /vault/:roundId page
//   progression      level chip, /quests challenges, badges and unlock toasts (the Worker also needs FEATURE_PROGRESSION=on)
//   chat             chat rooms: global, assets, vaults (the dock on the vault page, /chat)
//   chat_dms         direct messages and message requests (/messages)
//   chat_groups      private groups (/groups/:id)
//   profiles         player profiles (/u/:handle), your stats (/me/stats) and the edit sheet
//   status_page      /status (health of every part, 24 h strip, SLOs) and the degraded banner (the Worker also needs FEATURE_STATUS=on)
//   ai_assistant     the /assistant chat and the "Ask" links (the Worker also needs FEATURE_AI=on)
//   spectator        /watch/:target and /t/:tournament/live: watch a vault without an account (Worker needs FEATURE_SPECTATOR=on)
//   community_challenges  /challenges/c: community vs community challenges (Worker needs FEATURE_COMMUNITY_CHALLENGES=on)
//   teams            /teams, team pages, manage and matches (the Worker also needs FEATURE_TEAMS=on)
//   partners         partner apply form, dashboard (/partners), public page (/p/:slug), admin queue (the Worker also needs FEATURE_PARTNERS=on)
//   head_to_head     duels: /challenges, /challenges/:id, /vs/:a/:b and the /ch/:id share page (Worker: FEATURE_HEAD_TO_HEAD)
//   tournaments      /t: tournament list, detail, standings and prizes (the Worker also needs FEATURE_TOURNAMENTS=on)
//   ai_market        the cached SOL and BTC price brief on /insights and the vault page (Worker: FEATURE_AI_MARKET=on)
//   ai_community     community digests, trending topics and "ask the board" search (Worker: FEATURE_AI_COMMUNITY=on)
//   ai_moderation    the AI "why held" row for moderators on /mod (Worker: MODERATION_CLASSIFIER=ai)
//   analytics_admin  /admin/analytics for the team (the Worker also needs FEATURE_ANALYTICS=on and an ADMIN_WALLETS wallet)
//   how_it_works     /assistant/how-it-works, the explainer with a recorded assistant trace
//   developer_portal the /developers portal: keys, docs, limits, examples (the Worker also needs FEATURE_DEVELOPER_PORTAL=on)
//   embed_widget    the widget builder in the portal (the Worker also needs FEATURE_EMBED=on)
//   oracle_panel     /oracle: the prices a vault settles on and whether the feeds are alive (Worker: FEATURE_ORACLE_PANEL)
//   credentials      /me/credentials: claim a non-transferable badge on Solana (Worker: FEATURE_CREDENTIALS)
//   bots             /connect: Telegram and Discord (Worker: FEATURE_BOTS)
//   solana_pay       /connect: the phone QR code (Worker: FEATURE_SOLANA_PAY)
//   call_markets     live call prices on the vault page: each call of a featured vault trades on the
//                    PREDICT pm-AMM (ADR 0038; the Worker's FEATURE_CALL_MARKETS pays the fees)
//   ui_gallery       dev only: /ui, the page that shows every shared UI part (never on in production)

import { useSyncExternalStore } from "react";
import { isFlagOn, subscribeFlags } from "./analytics";

export type Flag =
  | "wallet-connect"
  | "wallet-link"
  | "sign-in"
  | "turnstile"
  | "realtime_vaults"
  | "communities"
  | "discussions"
  | "discussions_images"
  | "vault_modes"
  | "leaderboards"
  | "insights"
  | "moderation_tools"
  | "progression"
  | "notifications"
  | "web_push"
  | "chat"
  | "chat_dms"
  | "chat_groups"
  | "profiles"
  | "status_page"
  | "ai_assistant"
  | "spectator"
  | "community_challenges"
  | "teams"
  | "partners"
  | "head_to_head"
  | "tournaments"
  | "ai_market"
  | "ai_community"
  | "ai_moderation"
  | "analytics_admin"
  | "how_it_works"
  | "developer_portal"
  | "embed_widget"
  | "oracle_panel"
  | "credentials"
  | "bots"
  | "solana_pay"
  | "ui_gallery"
  | "call_markets"
  | "sharing"
  | "referrals";

export function useFlag(name: Flag): boolean {
  return useSyncExternalStore(subscribeFlags, () => isFlagOn(name));
}
