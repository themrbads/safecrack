// Thin stand-ins for contracts other Wave 3 / Wave 2 sessions own, with the documented
// signatures (docs/roadmap/briefs/wave3-contracts.md). Each one goes once its owner merges.
import type { Env } from "../lib/env";

/**
 * Both-direction block list of `wallet` (moderation's `blockedSet`).
 * TODO(safety-stub): switch to `import { blockedSet } from "../safety"` after moderation merges.
 */
export async function blockedSet(_env: Env, _wallet: string): Promise<Set<string>> {
  return new Set();
}

interface ProfileName {
  wallet: string;
  handle: string | null;
  display_name: string | null;
  wallet_visibility: string | null;
}

const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

/**
 * Display names for actors, safe to show the recipient: the profile's name or @handle, a short
 * wallet only when the owner didn't hide it, else "A player".
 * TODO(profiles-stub): use profiles-stats' `getProfileCards(env, wallets)` once it lands.
 * Until `profiles` exists (0007 not merged) every actor reads "A player".
 */
export async function actorNames(env: Env, wallets: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(wallets)].slice(0, 50);
  if (!unique.length) return out;
  try {
    const rows = await env.DB.prepare(
      `SELECT wallet, handle, display_name, wallet_visibility FROM profiles
       WHERE wallet IN (${unique.map(() => "?").join(",")})`,
    )
      .bind(...unique)
      .all<ProfileName>();
    const byWallet = new Map(rows.results.map((r) => [r.wallet, r]));
    for (const w of unique) {
      const p = byWallet.get(w);
      if (p?.display_name) out.set(w, p.display_name);
      else if (p?.handle) out.set(w, `@${p.handle}`);
      else if (p?.wallet_visibility === "hidden") out.set(w, "A player");
      else out.set(w, short(w));
    }
  } catch {
    for (const w of unique) out.set(w, "A player");
  }
  return out;
}
