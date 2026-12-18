// Owned by workstream: partners. API permissions for a partner's keys (ADR 0030, F9.6.06). The
// admin records which partner scopes a public-api key may use; public-api's middleware calls
// `scopesForKey` and applies the `partner` tier. This is not a second permission system: it is
// the one table public-api reads, and a suspended partner's grants read as empty.
import type { PartnerScope } from "@safecrack/shared/partners";
import { nowSecs } from "../lib/db";
import type { Env } from "../lib/env";
import { audit, type PartnerRow } from "./store";

export async function grantScopes(
  env: Env,
  p: PartnerRow,
  admin: string,
  keyId: string,
  scopes: readonly PartnerScope[],
  now = nowSecs(),
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO partner_key_grants (key_id, partner_id, scopes, granted_by, granted_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (key_id) DO UPDATE SET partner_id = excluded.partner_id, scopes = excluded.scopes,
       granted_by = excluded.granted_by, granted_at = excluded.granted_at`,
  )
    .bind(keyId, p.id, JSON.stringify([...new Set(scopes)]), admin, now)
    .run();
  await audit(env, p.id, admin, "key_grant", `${keyId}:${scopes.length}`, now);
}

export async function listGrants(env: Pick<Env, "DB">, partnerId: string) {
  const { results } = await env.DB.prepare(
    "SELECT key_id, scopes, granted_at FROM partner_key_grants WHERE partner_id = ?1 ORDER BY granted_at DESC LIMIT 50",
  )
    .bind(partnerId)
    .all<{ key_id: string; scopes: string; granted_at: number }>();
  return results.map((r) => ({
    keyId: r.key_id,
    scopes: JSON.parse(r.scopes) as PartnerScope[],
    grantedAt: r.granted_at,
  }));
}

/** What public-api asks on every call for a key with the `partner` tier. Empty when suspended. */
export async function scopesForKey(env: Pick<Env, "DB">, keyId: string): Promise<PartnerScope[]> {
  const r = await env.DB.prepare(
    `SELECT g.scopes FROM partner_key_grants g JOIN partners p ON p.id = g.partner_id
      WHERE g.key_id = ?1 AND p.status = 'approved'`,
  )
    .bind(keyId)
    .first<{ scopes: string }>();
  return r ? (JSON.parse(r.scopes) as PartnerScope[]) : [];
}
