// Owned by workstream: progression (stub). "Linked wallets": a player's own second wallet.
// Tailing your own second wallet's pick earns no progression. The real check (burner links,
// shared faucet buckets, wallets that only ever tail one poster) belongs to `leaderboards`;
// when it merges, `impl` points at it and nothing else here changes.

type LinkedTails = (db: D1Database, pairs: readonly [string, string][]) => Promise<Set<string>>;

/** Stub: nothing is linked yet (no link data on the server until leaderboards lands). */
const none: LinkedTails = async () => new Set();
let impl: LinkedTails = none;

/** Of the given [tailer, poster] pairs, the linked ones, as `tailer:poster` strings. */
export const linkedTails: LinkedTails = (db, pairs) => impl(db, pairs);

/** Tests only: swap the check (pass nothing to restore the stub). */
export function setLinkedTailsForTests(fn?: LinkedTails): void {
  impl = fn ?? none;
}
