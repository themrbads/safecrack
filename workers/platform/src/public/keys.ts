// Owned by workstream: public-api. Making, hashing and looking up API keys (ADR 0021).
//
// The key is 32 random bytes, so it is already as unguessable as a hash output. A fast SHA-256 is
// therefore the right way to store it: a slow password hash (argon2, bcrypt) only helps against
// guessing low-entropy secrets, and would cost far more than the 10 ms CPU a free Worker request
// has. The database holds only the hash and an 8-character display prefix.
import {
  type KeyKind,
  formatApiKey,
  parseApiKey,
  type PublicScope,
  type Tier,
} from "@safecrack/shared/public-api";
import type { Env } from "../lib/env";
import type { AuthedKey } from "./types";

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface NewKey {
  /** The whole key. Shown to the developer once; never stored or logged. */
  key: string;
  id: string;
  prefix: string;
  hash: string;
}

export async function generateKey(kind: KeyKind): Promise<NewKey> {
  const key = formatApiKey(kind, crypto.getRandomValues(new Uint8Array(32)));
  const parsed = parseApiKey(key);
  if (!parsed) throw new Error("generated an invalid key");
  const idBytes = crypto.getRandomValues(new Uint8Array(8));
  const id = `key_${[...idBytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  return { key, id, prefix: parsed.display, hash: await sha256Hex(key) };
}

// ---------------------------------------------------------------------------------------------
// Lookup with a short isolate cache

/** A revoked key stops working within this long on every isolate (ADR 0021). */
export const KEY_CACHE_MS = 30_000;
const CACHE_MAX = 2_000;

interface KeyRow {
  id: string;
  developer: string;
  kind: "live" | "test";
  prefix: string;
  scopes: string;
  tier: Tier;
  revoked_at: number | null;
  dev_status: string;
}

type Cached = { at: number; key: AuthedKey | null };
const cache = new Map<string, Cached>();

export const clearKeyCache = () => cache.clear();

/**
 * The key behind this hash, or null when it is unknown, revoked, past its rotation grace
 * period, or its developer is suspended. Unknown hashes are cached too, so a flood of made-up
 * keys costs one D1 read per hash per 30 s rather than one per call.
 */
export async function findKey(
  env: Env,
  hash: string,
  nowMs = Date.now(),
): Promise<AuthedKey | null> {
  const hit = cache.get(hash);
  if (hit && nowMs - hit.at < KEY_CACHE_MS) return stillValid(hit.key, nowMs);
  const row = await env.DB.prepare(
    `SELECT k.id, k.developer, k.kind, k.prefix, k.scopes, k.tier, k.revoked_at, d.status AS dev_status
     FROM api_keys k JOIN developers d ON d.wallet = k.developer WHERE k.key_hash = ?`,
  )
    .bind(hash)
    .first<KeyRow>();
  let key: AuthedKey | null = null;
  if (row && row.dev_status === "active") {
    let scopes: PublicScope[] = [];
    try {
      scopes = JSON.parse(row.scopes) as PublicScope[];
    } catch {}
    // `revokedAt` stays on the cached key so a rotation grace period ends on time.
    key = {
      id: row.id,
      developer: row.developer,
      kind: row.kind,
      prefix: row.prefix,
      scopes,
      tier: row.tier,
      revokedAt: row.revoked_at,
    };
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(hash, { at: nowMs, key });
  return stillValid(key, nowMs);
}

function stillValid(key: AuthedKey | null, nowMs: number): AuthedKey | null {
  if (!key) return null;
  if (key.revokedAt !== null && key.revokedAt * 1000 <= nowMs) return null;
  return key;
}
