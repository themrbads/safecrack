// Owned by workstream: platform-core. Open tickets from the indexer's D1 read model, used when the
// RPC refuses getProgramAccounts. Free RPC plans that let a Worker in (Alchemy) don't serve that
// method, and Helius's free credits can run out, so the ticket lists fall back to D1, which the
// minute cron keeps current from getSignaturesForAddress + getTransaction (both allowed).
// Display only: the chain still decides who gets paid (roadmap 17.1).
import { log } from "../log";

export interface OpenTicketRow {
  address: string;
  round: string;
  owner: string;
  picks: number;
  poster: string | null;
}

// Tickets whose account is still open on chain: entered, not yet claimed (the program closes a
// ticket when it pays or refunds it, and the indexer then sets claim_sig). The limit is more than
// any round has had and keeps one query's rows read bounded.
export async function openTicketsOf(
  db: D1Database,
  by: "round" | "owner",
  key: string,
): Promise<OpenTicketRow[]> {
  const stmt =
    by === "round"
      ? db.prepare(
          `SELECT address, round, owner, picks, poster FROM tickets
           WHERE round = ?1 AND owner IS NOT NULL AND picks IS NOT NULL AND claim_sig IS NULL
           ORDER BY entry_slot, address LIMIT 2000`,
        )
      : db.prepare(
          `SELECT address, round, owner, picks, poster FROM tickets
           WHERE owner = ?1 AND picks IS NOT NULL AND claim_sig IS NULL
           ORDER BY entry_slot, address LIMIT 2000`,
        );
  const { results } = await stmt.bind(key).all<OpenTicketRow>();
  return results;
}

/** After a refused scan, use D1 for this long before asking the RPC again (per isolate). */
export const SCAN_RETRY_MS = 5 * 60_000;
let refusedAt = Number.NEGATIVE_INFINITY;

export function resetTicketScan(): void {
  refusedAt = Number.NEGATIVE_INFINITY;
}

/**
 * Runs the chain scan; if it fails and D1 is there, answers from D1 instead and skips the scan
 * for SCAN_RETRY_MS. With no D1 the scan's error is thrown as before.
 */
export async function scanOrD1<T>(
  scan: () => Promise<T[]>,
  fromD1: (() => Promise<T[]>) | undefined,
): Promise<T[]> {
  if (fromD1 && Date.now() - refusedAt < SCAN_RETRY_MS) return fromD1();
  try {
    return await scan();
  } catch (err) {
    if (!fromD1) throw err;
    refusedAt = Date.now();
    log("warn", "ticket scan failed, reading tickets from D1", { err: String(err).slice(0, 200) });
    return fromD1();
  }
}
