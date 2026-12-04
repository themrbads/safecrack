// Owned by workstream: insights. Which wallets must not be looked up by address. Profiles core
// (migrations/0007_profiles.sql) has two switches: wallet_visibility = 'hidden' (never show the
// wallet) and profile_visibility = 'private' (no public stats). Either one hides the wallet here.
// If the check itself fails, every wallet asked about counts as hidden (fail closed).
export async function hiddenWallets(db: D1Database, wallets: string[]): Promise<Set<string>> {
  const list = [...new Set(wallets)];
  if (list.length === 0) return new Set();
  try {
    // Chunks of 90 stay under D1's 100 bound parameters; one batch is one round trip.
    const parts: string[][] = [];
    for (let i = 0; i < list.length; i += 90) parts.push(list.slice(i, i + 90));
    const res = await db.batch<{ wallet: string }>(
      parts.map((part) =>
        db
          .prepare(
            `SELECT wallet FROM profiles
             WHERE (wallet_visibility = 'hidden' OR profile_visibility = 'private')
               AND wallet IN (${part.map(() => "?").join(",")})`,
          )
          .bind(...part),
      ),
    );
    return new Set(res.flatMap((r) => r.results.map((x) => x.wallet)));
  } catch (err) {
    console.error(JSON.stringify({ msg: "insights.privacy_check_failed", err: String(err) }));
    return new Set(list);
  }
}
