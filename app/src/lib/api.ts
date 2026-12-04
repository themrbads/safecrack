// Server address and JSON calls, shared by the landing page and the app.
// Kept free of Solana code so the landing page stays tiny.

import type { GameState } from "./types";

const API_KEY = "safecrack.api.v1";

/**
 * Where the round server is, first match wins:
 *  1. a link with ?api=https://... (remembered, because a tunnel URL changes on restart)
 *  2. an address remembered from an earlier ?api= link
 *  3. VITE_API_URL at build time (the GitHub Pages build sets it)
 *  4. the same origin's /api/v1/game when the Worker serves the app (a production build at base /)
 *  5. a local ops server on :8787 (dev)
 */
export function resolveApi(o: { link: string | null; stored: string | null; env?: string; origin: string; worker: boolean }): string {
  const api = o.link || o.stored || o.env || (o.worker ? `${o.origin}/api/v1/game` : "http://localhost:8787");
  return api.replace(/\/$/, "");
}

function apiUrl() {
  const link = new URLSearchParams(location.search).get("api");
  let stored: string | null = null;
  try {
    if (link) localStorage.setItem(API_KEY, link);
    else stored = localStorage.getItem(API_KEY);
  } catch {
    /* storage blocked: use the link or the default */
  }
  return resolveApi({
    link,
    stored,
    env: import.meta.env.VITE_API_URL,
    origin: location.origin,
    worker: import.meta.env.PROD && import.meta.env.BASE_URL === "/",
  });
}
export const API = apiUrl();

/** The message in an error body: the Worker's {error: {message}} or the old server's {error: "text"}. */
export function errorText(body: unknown, status: number): string {
  const e = (body as { error?: unknown } | null)?.error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  return `Server error ${status}`;
}

export async function call<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(
    API + path,
    body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {},
  );
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return j as T;
}

export const getState = (owner?: string | null) => call<GameState>(owner ? `/state?owner=${owner}` : "/state");
