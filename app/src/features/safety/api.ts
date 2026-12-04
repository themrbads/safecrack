// Calls to the Worker's safety routes (workers/platform/src/routes/safety.ts). They need the
// session cookie, so like sign-in they work where the Worker serves the app.
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export class SafetyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** ".../api/v1", or null on builds that talk to the old ops server. */
export const safetyBase = () => accountBase(API);

export async function sapi<T = Record<string, unknown>>(path: string, method = "GET", body?: unknown): Promise<T> {
  const base = safetyBase();
  if (!base) throw new SafetyError("This needs the Safecrack server, which this build doesn't use", 0);
  const r = await fetch(base + path, {
    method,
    credentials: "include",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new SafetyError(errorText(j, r.status), r.status);
  return j as T;
}

export interface ModAction {
  id: number;
  scope: string;
  kind: string;
  reason: string;
  createdAt: number;
  expiresAt: number | null;
  liftedAt: number | null;
  appealed: number;
}
export interface AppealRow {
  id: number;
  sanctionId: number;
  text: string;
  status: string;
  createdAt: number;
  reviewedAt: number | null;
  sanction: { kind: string; reason: string; snapshot: { text?: string } | null; createdAt: number };
}
export interface QueueItem {
  targetKind: string;
  targetId: string;
  scope: string;
  author: string | null;
  status: string;
  openReports: number;
  weight: number;
  held: boolean;
  labels: string[];
  snapshot: { text?: string; author?: string; createdAt?: number; url?: string } | null;
  reasons: Record<string, number>;
  notes: string[];
  firstAt: number;
  lastAt: number;
}
export interface LogEntry {
  id: number;
  actor: string;
  action: string;
  targetKind: string;
  targetId: string;
  targetWallet: string | null;
  scope: string;
  reason: string;
  note: string | null;
  undoOf: number | null;
  createdAt: number;
}
export interface AppealQueueItem extends AppealRow {
  wallet: string;
  scope: string;
}

export const REASON_LABELS: Record<string, string> = {
  spam: "Spam",
  scam: "Scam or fake giveaway",
  harassment: "Harassment",
  hate: "Hate",
  doxxing: "Sharing private details",
  impersonation: "Pretending to be someone",
  sexual: "Sexual content",
  financial_advice: "Financial advice",
  off_topic: "Off topic",
  other: "Something else",
};

// Community staff get opaque refs ("user-1a2b3c") instead of wallets: show those whole.
export const short = (wallet: string | null) =>
  !wallet ? "unknown" : wallet.startsWith("user-") ? wallet : `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
export const when = (secs: number) => new Date(secs * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
