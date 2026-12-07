// Calls to /api/v1/community-challenges (ADR 0025). Lists carry profile cards only, never a wallet.
import type {
  ChallengeKind,
  ChallengeRules,
  ChallengeSummary,
  ChallengeView,
  CreateChallengeBody,
  JoinChallengeBody,
} from "@safecrack/shared/community-challenges";
import { req } from "../communities/api";

export type Invitation = ChallengeSummary & { expiresAt: number };

export const presets = () => req<{ presets: ChallengeRules[] }>("GET", "/community-challenges/presets");
export const ofCommunity = (slug: string) =>
  req<{ challenges: ChallengeSummary[] }>("GET", `/community-challenges?community=${encodeURIComponent(slug)}`);
export const mineChallenges = () => req<{ challenges: ChallengeSummary[] }>("GET", "/community-challenges/me");
export const invitations = () => req<{ invitations: Invitation[] }>("GET", "/community-challenges/invitations");
export const detail = (id: string) => req<ChallengeView>("GET", `/community-challenges/${encodeURIComponent(id)}`);
export const create = (body: CreateChallengeBody) => req<{ id: string }>("POST", "/community-challenges", body);
export const join = (id: string, body: JoinChallengeBody) =>
  req<unknown>("POST", `/community-challenges/${encodeURIComponent(id)}/join`, body);
export const answer = (id: string, verb: "accept" | "decline" | "cancel") =>
  req<{ status: string }>("POST", `/community-challenges/${encodeURIComponent(id)}/${verb}`);

export const KIND_LABEL: Record<ChallengeKind, string> = {
  camp: "SOL camp vs BTC camp",
  versus: "Community vs community",
  weekly: "Weekly challenge",
  five_vault: "Five-vault accuracy",
  tournament: "Community tournament",
  new_members: "New-member push",
};

/** "2 days left", "5 hours left", "Ends soon", or "Ended". */
export function timeLeft(endsAt: number, nowMs = Date.now()): string {
  const s = endsAt - Math.floor(nowMs / 1000);
  if (s <= 0) return "Ended";
  if (s >= 86_400) return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h left`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m left`;
  return s >= 60 ? `${Math.floor(s / 60)}m left` : "Ends soon";
}

export const day = (secs: number) => new Date(secs * 1000).toLocaleDateString([], { dateStyle: "medium" });
