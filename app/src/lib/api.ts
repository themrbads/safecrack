// Server address and JSON calls, shared by the landing page and the app.
// Kept free of Solana code so the landing page stays tiny.

import { reportPlayRefusal } from "./play-refusal";
import type { GameState } from "./types";

const API_KEY = "safecrack.api.v1";

/**
 * Where the round server is, first match wins:
 *  1. a link with ?api=https://... (kept for this tab's session only)
 *  2. an address from an earlier ?api= link in this session
 *  3. VITE_API_URL at build time (the GitHub Pages build sets it)
 *  4. the same origin's /api/v1/game when the Worker serves the app (a production build at base /)
 *  5. a local ops server on :8787 (dev)
 */
export function resolveApi(o: { link: string | null; stored: string | null; env?: string; origin: string; worker: boolean }): string {
  const api = o.link || o.stored || o.env || (o.worker ? `${o.origin}/api/v1/game` : "http://localhost:8787");
  return api.replace(/\/$/, "");
}

// A ?api= server is a testing tool, and a hostile one could try to get a ticket signed for
// something else (lib/chain.ts refuses that). So an override lasts one session, never longer,
// and the app shows a banner while one is in use. Overrides saved for good by older builds
// are dropped.
const defaults = {
  env: import.meta.env.VITE_API_URL,
  origin: location.origin,
  worker: import.meta.env.PROD && import.meta.env.BASE_URL === "/",
};

function apiUrl() {
  const link = new URLSearchParams(location.search).get("api");
  let stored: string | null = null;
  try {
    localStorage.removeItem(API_KEY);
    if (link) sessionStorage.setItem(API_KEY, link);
    else stored = sessionStorage.getItem(API_KEY);
  } catch {
    /* storage blocked: use the link or the default */
  }
  return resolveApi({ link, stored, ...defaults });
}
export const API = apiUrl();
export const DEFAULT_API = resolveApi({ link: null, stored: null, ...defaults });
/** A ?api= link points this tab at another server. */
export const apiOverridden = API !== DEFAULT_API;

/** Back to the real server: forget the override and reload without ?api=. */
export function clearApiOverride() {
  try {
    sessionStorage.removeItem(API_KEY);
  } catch {
    /* nothing stored */
  }
  const url = new URL(location.href);
  url.searchParams.delete("api");
  location.replace(url);
}

/** The message in an error body: the Worker's {error: {message}} or the old server's {error: "text"}. */
export function errorText(body: unknown, status: number): string {
  const e = (body as { error?: unknown } | null)?.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  return `Server error ${status}`;
}

/** A failed call that keeps the Worker's request id, so a player can quote it (error screen). */
export class ApiCallError extends Error {
  constructor(
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

/** The request id in an error body ({error: {requestId}}), if the Worker sent one. */
export function requestIdFrom(body: unknown): string | undefined {
  const id = (body as { error?: { requestId?: unknown } } | null)?.error?.requestId;
  return typeof id === "string" ? id : undefined;
}

export const requestIdOf = (err: unknown): string | undefined => (err instanceof ApiCallError ? err.requestId : undefined);

export async function call<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(
    API + path,
    body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {},
  );
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 403) reportPlayRefusal(j);
    throw new Error(errorText(j, r.status));
  }
  if (!r.ok) throw new ApiCallError(errorText(j, r.status), requestIdFrom(j));
  return j as T;
}

export function getState(owner?: string | null, pool?: string | null) {
  const q = new URLSearchParams();
  if (owner) q.set("owner", owner);
  if (pool) q.set("pool", pool); // a special vault's pool (vault-modes); none means the main pool
  const qs = q.toString();
  return call<GameState>(qs ? `/state?${qs}` : "/state");
}
