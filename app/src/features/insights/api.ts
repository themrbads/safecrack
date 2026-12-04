// Insights API calls (workstream: insights): the Worker's /api/v1/insights, /rounds, /exports.
// The old ops server has none of these, so `insightsBase` is null there and the screens say so.

import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export const insightsBase = accountBase(API);

export type Majority = "yes" | "no" | "tie" | null;
export interface Share {
  correct: number;
  total: number;
  pct: number | null;
}

export interface CrowdRecord {
  from: string;
  days: number;
  rounds: number;
  tickets: number;
  majority: Share;
  minority: Share;
  ties: number;
  consensus: Share;
  perfectRounds: number;
  byAsset: { asset: string; rounds: number; majority: Share }[];
  byMode: { mode: string; rounds: number; majority: Share }[];
  daily: { day: string; rounds: number; majority: Share }[];
}

export interface Compare {
  wallet: string;
  rounds: number;
  tickets: number;
  perfectTickets: number;
  you: Share;
  crowd: Share;
  withMajority: Share & { share: number | null };
  againstMajority: Share;
  tieCalls: number;
}

export interface HistoryItem {
  address: string;
  pool: string;
  roundId: string | null;
  mode: string;
  state: "open" | "settled" | "void";
  lockTs: number;
  tickets: number;
  yesPct: (number | null)[];
  majority: Majority[];
  result: string | null;
  majorityRight: number | null;
  calls: number | null;
  crowdWrong: boolean | null;
  market: string | null;
  pot: string | null;
  winners: number | null;
}

export interface HistoryPage {
  items: HistoryItem[];
  nextCursor: string | null;
}

export interface CurvePoint {
  minutesBefore: number;
  tickets: number;
  yesPct: (number | null)[];
}

export interface RoundDetail {
  address: string;
  pool: string;
  roundId: string | null;
  state: "open" | "settled" | "void";
  lockTs: number | null;
  endTs: number | null;
  questions: { n: number; label: string; asset: string; result: "yes" | "no" | null }[];
  prices: {
    feed: number;
    asset: string;
    start: { value: number; publishTs: number } | null;
    end: { value: number; publishTs: number } | null;
    moveBps: number | null;
  }[];
  crowd: {
    tickets: number;
    legs: { yes: number; no: number; yesPct: number | null; majority: Majority; consensus: boolean; majorityRight: boolean | null }[];
    majorityRight: number | null;
    calls: number | null;
    crowdWrong: boolean | null;
    curve: CurvePoint[];
    shift: { early: number; late: number; shift: (number | null)[] };
  };
  outcome: { result: string | null; resultMask: number | null; pot: string | null; winners: number | null; paidScore: number | null };
  mine: { address: string; picks: number; outcome: string | null; score: number | null; payout: string | null }[];
}

export interface HistoryFilters {
  from?: string;
  to?: string;
  result?: string;
  crowd?: "" | "wrong" | "right";
  market?: "" | "calm" | "normal" | "wild";
  q?: string;
}

export function query(params: Record<string, string | number | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

// `session: true` sends the session cookie. Only signed-in calls do: public reads answer with
// `access-control-allow-origin: *`, which browsers refuse to pair with credentials, and the
// signed-in app is same-origin (the Worker serves it; see lib/auth.ts), so the cookie is first-party.
async function get<T>(path: string, session = false): Promise<T> {
  if (!insightsBase) throw new Error("Insights need the Safecrack Worker");
  const r = await fetch(insightsBase + path, session ? { credentials: "include" } : undefined);
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as T;
}

export const getCrowd = (days: number) => get<CrowdRecord>(`/insights/crowd${query({ days })}`);
/** `wallet` is an address, or "me" for the signed-in wallet (also shows a private profile to its owner). */
export const getCompare = (wallet: string, days: number) => get<Compare>(`/insights/compare${query({ wallet, days })}`, wallet === "me");
export const getHistory = (f: HistoryFilters, cursor?: string | null) =>
  get<HistoryPage>(
    `/rounds${query({
      from: f.from,
      to: f.to,
      result: f.result && /^[YN?]{5}$/i.test(f.result) ? f.result.toUpperCase() : undefined,
      crowd: f.crowd,
      market: f.market,
      q: f.q?.trim(),
      limit: 20,
      cursor,
    })}`,
  );
// Your tickets come from the session cookie (same origin), not from a wallet in the URL.
export const getRound = (id: string, pool: string, signedIn: boolean) => get<RoundDetail>(`/rounds/${id}${query({ pool })}`, signedIn);

/** Export link for a dataset over the filter's date range (the Worker requires one). */
export function exportUrl(dataset: "rounds" | "crowd" | "prices", format: "csv" | "json", f: HistoryFilters, today = new Date()): string {
  const to = f.to || new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
  const from = f.from || new Date(new Date(to).getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  return `${insightsBase ?? ""}/exports/${dataset}.${format}${query({ from, to })}`;
}

/** A Pyth price with sensible decimals for its size. */
export const price = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 1000 ? 0 : 2 });
/** Signed basis points as a percent: 17 -> "+0.17%". */
export const bps = (n: number | null) => (n === null ? "–" : `${n >= 0 ? "+" : "−"}${(Math.abs(n) / 100).toFixed(2)}%`);
export const pctText = (s: { pct: number | null }) => (s.pct === null ? "–" : `${s.pct}%`);
