// Owned by workstream: insights. Which wallets asked to keep their profile private. The column
// comes from profiles-stats (`profiles.profile_visibility`, see its brief); until that table
// exists every profile is public, so "no such table" reads as "nobody hidden".
export async function hiddenWallets(db: D1Database, wallets: string[]): Promise<Set<string>> {
  const list = [...new Set(wallets)];
  if (list.length === 0) return new Set();
  try {
    const rows = await db
      .prepare(
        `SELECT wallet FROM profiles WHERE profile_visibility = 'private'
         AND wallet IN (${list.map(() => "?").join(",")})`,
      )
      .bind(...list)
      .all<{ wallet: string }>();
    return new Set(rows.results.map((r) => r.wallet));
  } catch (err) {
    if (/no such (table|column)/i.test(String(err))) return new Set();
    throw err;
  }
}
