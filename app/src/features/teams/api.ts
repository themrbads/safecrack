// Calls to /api/v1/teams for the signed-in player (session cookie). Owned by workstream: teams.
// The Worker answers 404 for everything while FEATURE_TEAMS is off; the screens read that as "not open yet".
import type {
  CreateTeam,
  TeamBoardRow,
  TeamInviteView,
  TeamManageView,
  TeamMatchView,
  TeamPage,
  TeamsMine,
  TeamSummary,
  UpdateTeam,
} from "@safecrack/shared/teams";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export class TeamError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: { field?: string; problem?: string },
  ) {
    super(message);
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = accountBase(API);
  if (!base) throw new TeamError("Teams need the Safecrack server, which this build doesn't use", 0);
  const r = await fetch(`${base}${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const details = (j as { error?: { details?: TeamError["details"] } })?.error?.details;
    throw new TeamError(errorText(j, r.status), r.status, details);
  }
  return j as T;
}

const seg = encodeURIComponent;

export type BoardWindow = "7d" | "all";

export const directory = (q = "") => req<{ teams: TeamSummary[] }>("GET", `/teams${q ? `?q=${seg(q)}` : ""}`);
export const leaderboard = (win: BoardWindow) => req<{ win: BoardWindow; rows: TeamBoardRow[] }>("GET", `/teams/leaderboard?win=${win}`);
export const mine = () => req<TeamsMine>("GET", "/teams/mine");
export const createTeam = (body: CreateTeam) => req<{ team: TeamSummary }>("POST", "/teams", body);
export const getTeam = (slug: string) => req<TeamPage>("GET", `/teams/${seg(slug)}`);
export const updateTeam = (slug: string, body: UpdateTeam) => req<{ team: TeamSummary }>("PATCH", `/teams/${seg(slug)}`, body);
export const joinTeam = (slug: string, code?: string) =>
  req<{ ok: true; role: string }>("POST", `/teams/${seg(slug)}/join`, code ? { code } : {});
export const leaveTeam = (slug: string) => req<{ ok: true }>("POST", `/teams/${seg(slug)}/leave`);
export const disbandTeam = (slug: string) => req<{ ok: true }>("POST", `/teams/${seg(slug)}/disband`);
export const transferTeam = (slug: string, ref: string) => req<{ ok: true }>("POST", `/teams/${seg(slug)}/transfer`, { ref });
export const manage = (slug: string) => req<TeamManageView>("GET", `/teams/${seg(slug)}/manage`);
export const inviteHandle = (slug: string, handle: string) => req<{ ok: true }>("POST", `/teams/${seg(slug)}/invites`, { handle });
export const createLink = (slug: string, maxUses?: number) =>
  req<{ invite: TeamInviteView }>("POST", `/teams/${seg(slug)}/links`, maxUses ? { maxUses } : {});
export const revokeInvite = (slug: string, id: number) => req<{ ok: true }>("DELETE", `/teams/${seg(slug)}/invites/${id}`);
export const removeMember = (slug: string, ref: string) => req<{ ok: true }>("POST", `/teams/${seg(slug)}/members/remove`, { ref });
export const setRole = (slug: string, ref: string, role: "officer" | "member") =>
  req<{ ok: true }>("POST", `/teams/${seg(slug)}/members/role`, { ref, role });
export const matches = (slug: string) => req<{ matches: TeamMatchView[] }>("GET", `/teams/${seg(slug)}/matches`);
export const getMatch = (slug: string, id: string) => req<{ match: TeamMatchView }>("GET", `/teams/${seg(slug)}/matches/${seg(id)}`);
export const proposeMatch = (slug: string, body: { opponent: string; rounds: 5 | 10; startsAt: number }) =>
  req<{ match: TeamMatchView }>("POST", `/teams/${seg(slug)}/matches`, body);
export const answerMatch = (slug: string, id: string, accept: boolean) =>
  req<{ match: TeamMatchView }>("POST", `/teams/${seg(slug)}/matches/${seg(id)}/answer`, { accept });

/** The server is not serving teams (flag off) or the team is not visible to this viewer. */
export const isMissing = (e: unknown) => e instanceof TeamError && e.status === 404;

/** The one place error text becomes something a person reads: a plain sentence, never a status code. */
export const friendly = (e: unknown, fallback: string) =>
  e instanceof TeamError && e.status >= 400 && e.status < 500 && e.status !== 404 && e.message && !/^Server error/.test(e.message)
    ? e.message
    : fallback;

/** One retry for a network hiccup; a 404 (flag off, private) is an answer, so it is not retried. */
export const retryOnce = (count: number, e: unknown) => count < 1 && !isMissing(e);
