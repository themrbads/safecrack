// Calls to /api/v1/communities for the signed-in player (session cookie). Owned by workstream: communities.
import type { CommunityEvent, CommunityPage, CommunitySummary, DiscoverMode } from "@safecrack/shared/communities";
import type { ProfileCard } from "@safecrack/shared";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export class CommunityError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: { problem?: string; rules?: string[]; version?: number },
  ) {
    super(message);
  }
}

export async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = accountBase(API);
  if (!base) throw new CommunityError("Communities need the Safecrack server, which this build doesn't use", 0);
  const r = await fetch(`${base}${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const details = (j as { error?: { details?: CommunityError["details"] } })?.error?.details;
    throw new CommunityError(errorText(j, r.status), r.status, details);
  }
  return j as T;
}

export type Summary = CommunitySummary & { reason?: string; myRole?: string; myStatus?: string };
export type Page = CommunityPage & { restricted: boolean };
export type MemberRow = { card: ProfileCard; role: string; joinedAt: number; ref?: string; at?: number };
export type EventRow = CommunityEvent;

export const discover = (mode: DiscoverMode, q = "", tag = "") => {
  const p = new URLSearchParams({ mode });
  if (q) p.set("q", q);
  if (tag) p.set("tag", tag);
  return req<{ communities: Summary[]; fallback?: string }>("GET", `/discover/communities?${p}`);
};
export const mine = () => req<{ communities: Summary[] }>("GET", "/communities/mine");
export const page = (slug: string) => req<{ community: Page }>("GET", `/communities/${slug}`);
export const members = (slug: string, role = "") =>
  req<{ members: MemberRow[]; nextCursor: string | null }>("GET", `/communities/${slug}/members${role ? `?role=${role}` : ""}`);
export const requests = (slug: string) => req<{ requests: MemberRow[] }>("GET", `/communities/${slug}/requests`);
export const events = (slug: string) => req<{ events: EventRow[] }>("GET", `/communities/${slug}/events`);
export const announcements = (slug: string) =>
  req<{ announcements: { id: number; text: string; createdAt: number; author: ProfileCard }[] }>(
    "GET",
    `/communities/${slug}/announcements`,
  );
