// Calls to /api/v1/tournaments (workstream: tournaments). The Worker sends play-USDC as
// base-unit strings, people as profile cards (never a wallet next to a card), times as unix seconds.
import type { PrizesView, RuleCheck, StandingsPage, TournamentView, TournamentYou } from "@safecrack/shared";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export type { PrizesView, RuleCheck, StandingsPage, TournamentView, TournamentYou };
export type { PersonCard, PrizeRow, StandingRow } from "@safecrack/shared";

export interface Announcement {
  id: number;
  text: string;
  createdAt: number;
}
export interface TournamentDetail {
  tournament: TournamentView;
  you: TournamentYou;
  announcements: Announcement[];
}
/** One vault's best ticket for the signed-in player, as the scoring script counts it. */
export interface MyRound {
  round: string;
  ticket: string;
  correct: number;
  perfect: boolean;
  points: number;
}
export interface MyScoring {
  points: number;
  rounds: MyRound[];
}
export interface MyTournament {
  tournament: TournamentView;
  rank: number;
  points: number;
  prize: string;
}

/** What a 503 on /claim carries while the Worker can't send the claim itself: the leaf and its proof. */
export interface ClaimDetails {
  amount: string;
  index: number;
  proof: string[];
}

export class TournamentError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: { checks?: RuleCheck[] } & Partial<ClaimDetails>,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function req<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const base = accountBase(API);
  if (!base) throw new TournamentError("Tournaments need the Safecrack server, which this build doesn't use", 0);
  const r = await fetch(`${base}${path}`, {
    method,
    credentials: "include",
    headers: method === "POST" ? { "content-type": "application/json" } : {},
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = (j as { error?: { code?: string; details?: TournamentError["details"] } })?.error;
    throw new TournamentError(errorText(j, r.status), r.status, e?.details, typeof e?.code === "string" ? e.code : undefined);
  }
  return j as T;
}

const enc = encodeURIComponent;

export const listTournaments = () => req<{ items: TournamentView[]; now: number }>("GET", "/tournaments");
export const getTournament = (id: string) => req<TournamentDetail>("GET", `/tournaments/${enc(id)}`);
export const registerFor = (id: string) => req<{ registered: boolean; created: boolean }>("POST", `/tournaments/${enc(id)}/register`);
export const getStandings = (id: string, cursor?: string | null) =>
  req<StandingsPage>("GET", `/tournaments/${enc(id)}/standings${cursor ? `?cursor=${enc(cursor)}` : ""}`);
export const getPrizes = (id: string) => req<PrizesView>("GET", `/tournaments/${enc(id)}/prizes`);
export const claimPrize = (id: string) => req<{ claimed?: boolean; signature?: string }>("POST", `/tournaments/${enc(id)}/claim`);

/** The claim endpoint answers 503 `upstream_unavailable` while automatic claiming is off. */
export const isClaimOff = (e: unknown): e is TournamentError => e instanceof TournamentError && e.status === 503;

/** /me answers the totals and a `history` of your best ticket per vault; the screens read it as `rounds`. */
export async function getMyScoring(id: string): Promise<MyScoring> {
  const r = await req<{ points: number; history?: MyRound[] }>("GET", `/tournaments/${enc(id)}/me`);
  return {
    points: r.points,
    rounds: (r.history ?? []).map(({ round, ticket, correct, perfect, points }) => ({ round, ticket, correct, perfect, points })),
  };
}

/** Your tournaments, newest first; null when you aren't signed in. */
export async function myTournaments(): Promise<MyTournament[] | null> {
  try {
    return (await req<{ items: MyTournament[] }>("GET", "/tournaments/mine")).items;
  } catch (e) {
    if (e instanceof TournamentError && e.status === 401) return null;
    throw e;
  }
}

/** Run a call that needs the session; on 401 sign in once (the burner silently) and retry. */
export async function withSignIn<T>(call: () => Promise<T>, signIn: () => Promise<unknown>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (!(e instanceof TournamentError) || e.status !== 401) throw e;
    await signIn();
    return call();
  }
}
