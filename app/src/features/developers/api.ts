// The developer portal's calls to the Worker's /api/v1/developer (public-api workstream, PR #50).
// Same-origin cookie session, like lib/auth. The types mirror @safecrack/shared/public-api; swap
// them for that import once PR #50 is on main (the shapes are the same).

import { useMutation, useQuery } from "@tanstack/react-query";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";
import { queryClient } from "../../state/game";

export type KeyKind = "live" | "test";
export type Tier = "sandbox" | "free" | "partner";

export interface ApiKey {
  id: string;
  name: string;
  kind: KeyKind;
  /** "sk_live_AbCd1234": enough to recognise a key, useless to use one. */
  prefix: string;
  scopes: string[];
  tier: Tier;
  createdAt: number;
  lastUsedAt: number | null;
  /** Set once revoked, or in the future while a rotated key is in its grace period. */
  revokedAt: number | null;
}
export interface Developer {
  name: string;
  contact: string | null;
  status: "active" | "suspended";
  acceptedTermsAt: number;
}
export interface CreatedKey {
  /** The whole key. This response is the only time it exists. */
  key: string;
  apiKey: ApiKey;
}

/** status 0: the request never got an answer (offline, server down). */
export class DevError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

async function send<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const base = accountBase(API);
  if (!base) throw new DevError("Keys need the Safecrack server.", 0);
  const r = await fetch(`${base}/developer${path}`, {
    method: init.method ?? "GET",
    credentials: "include",
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }).catch(() => null);
  if (!r) throw new DevError("Can't reach Safecrack right now.", 0);
  if (r.status === 204) return undefined as T;
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const wait = Number(r.headers.get("retry-after"));
    throw new DevError(errorText(j, r.status), r.status, Number.isFinite(wait) && wait > 0 ? wait : null);
  }
  return j as T;
}

export const developerKey = {
  me: ["developer", "me"] as const,
  keys: ["developer", "keys"] as const,
};

/**
 * The account, or null when this wallet has not registered yet (the Worker answers 403). A 404 is
 * different: the developer API is not switched on, and the page says so instead of offering a form.
 */
export function useDeveloper(enabled = true) {
  return useQuery({
    queryKey: developerKey.me,
    enabled,
    retry: false,
    queryFn: async () => {
      try {
        return (await send<{ developer: Developer }>("/me")).developer;
      } catch (e) {
        if (e instanceof DevError && e.status === 403) return null;
        throw e;
      }
    },
  });
}

export function useKeys(enabled: boolean) {
  return useQuery({
    queryKey: developerKey.keys,
    enabled,
    retry: false,
    queryFn: async () => (await send<{ keys: ApiKey[] }>("/keys")).keys,
  });
}

const refresh = () => queryClient.invalidateQueries({ queryKey: developerKey.keys });

/** The register request's body. The token is left out when the build has no human check. */
export function registerBody(b: { name: string; contact?: string; turnstileToken?: string }) {
  const { turnstileToken, ...rest } = b;
  return { ...rest, acceptTerms: true, ...(turnstileToken ? { turnstileToken } : {}) };
}

export function useRegister() {
  return useMutation({
    mutationFn: (b: { name: string; contact?: string; turnstileToken?: string }) =>
      send<{ developer: Developer }>("/register", { method: "POST", body: registerBody(b) }),
    onSuccess: (r) => queryClient.setQueryData(developerKey.me, r.developer),
  });
}
export function useCreateKey() {
  return useMutation({
    mutationFn: (b: { name: string; kind: KeyKind }) => send<CreatedKey>("/keys", { method: "POST", body: b }),
    onSuccess: refresh,
  });
}
export function useRotateKey() {
  return useMutation({
    mutationFn: (b: { id: string; graceHours: number }) =>
      send<CreatedKey>(`/keys/${encodeURIComponent(b.id)}/rotate`, { method: "POST", body: { graceHours: b.graceHours } }),
    onSuccess: refresh,
  });
}
export function useRevokeKey() {
  return useMutation({
    mutationFn: (id: string) => send<void>(`/keys/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
}

/** What to tell someone when a call failed: plain words, never a raw server message for 5xx. */
export function failure(e: unknown): string {
  if (!(e instanceof DevError)) return "Something went wrong. Try again.";
  if (e.status === 0) return "Can't reach Safecrack. Check your connection and try again.";
  if (e.status === 429)
    return e.retryAfter ? `Too many requests. Try again in ${e.retryAfter} seconds.` : "Too many requests. Wait a minute and try again.";
  if (e.status >= 500) return "Safecrack had a problem on its side. Try again in a minute.";
  return e.message;
}
