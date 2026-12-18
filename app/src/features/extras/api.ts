// Calls to the Worker's extras routes: /oracle, /credentials and /bots. A 404 on a GET means the
// server has that feature off (or there is no Worker, as on the GitHub Pages copy): callers get null.

import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export const extrasBase = () => accountBase(API);

export class ExtrasError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T | null> {
  const base = extrasBase();
  if (!base) return null;
  const r = await fetch(`${base}${path}`, { credentials: "include", ...init });
  if (r.status === 404 && !init?.method) return null;
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const details = (j as { error?: { details?: { code?: string } } } | null)?.error?.details;
    throw new ExtrasError(errorText(j, r.status), r.status, details?.code);
  }
  return j as T;
}

export type Verdict = "fresh" | "stale" | "missing";

export interface FeedStatus {
  feed: number;
  symbol: string;
  verdict: Verdict;
  price: string | null;
  confidence: string | null;
  expo: number | null;
  confidenceBps: number | null;
  confidenceTooWide: boolean;
  publishTime: number | null;
  ageSecs: number | null;
  checkedAt: number | null;
  gapSince: number | null;
  lastRead: string;
}

export interface OracleStatus {
  windowSecs: number;
  maxConfidenceBps: number;
  checkMaxAgeSecs: number;
  feeds: FeedStatus[];
  overall: Verdict;
  now: number;
}

export const getOracleStatus = () => call<OracleStatus>("/oracle/status");

export interface BotsStatus {
  discord: { interactions: boolean; channelWebhooks: boolean };
  telegram: { webhook: boolean; posts: boolean; username?: string | null };
}

export const getBotsStatus = () => call<BotsStatus>("/bots/status");

export interface CredentialItem {
  id: string;
  name: string;
  description: string;
  tier: "bronze" | "silver" | "gold";
  kind: "achievement" | "season";
  earnedAt: number;
  state: "unclaimed" | "pending" | "failed" | "minted";
  mint: string | null;
}

export interface MyCredentials {
  walletHidden: boolean;
  dailyCap: number;
  items: CredentialItem[];
}

export const getMyCredentials = () => call<MyCredentials>("/credentials/mine");

export interface ClaimMessage {
  message: string;
  issuedAt: number;
  walletHidden: boolean;
}

export const getClaimMessage = (achievement: string) =>
  call<ClaimMessage>(`/credentials/message?achievement=${encodeURIComponent(achievement)}`);

export interface ClaimResult {
  state: "minted";
  mint: string;
  signature: string | null;
  already: boolean;
}

export async function claimCredential(body: {
  achievement: string;
  issuedAt: number;
  signature: string;
  confirmHidden: boolean;
}): Promise<ClaimResult> {
  const r = await call<ClaimResult>("/credentials/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r) throw new ExtrasError("Credentials aren't available on this server", 404);
  return r;
}
