// Which duels the crank should settle. Pure so it can be tested without a chain.
// A duel is settled by anyone once its round has settled or been voided (programs/safecrack
// `settle_duel`); until it is accepted there is nothing to settle (an open duel is cancelled by its
// challenger instead), and a round that is still open must not be touched.
export const DUEL = { OPEN: 0, ACCEPTED: 1 };
export const ROUND_OPEN = 0;
/** Cap per sweep so one pass never blows the RPC budget. */
export const MAX_DUELS_PER_SWEEP = 10;

/**
 * @param duels   [{ publicKey, account: { state, round } }] from `program.account.duel.all()`
 * @param rounds  Map of round address (base58) to its `state` (0 open, 1 settled, 2 void)
 */
export function settleable(duels, rounds, max = MAX_DUELS_PER_SWEEP) {
  const out = [];
  for (const d of duels) {
    if (d.account.state !== DUEL.ACCEPTED) continue;
    const state = rounds.get(d.account.round.toBase58());
    if (state === undefined || state === ROUND_OPEN) continue;
    out.push(d);
    if (out.length >= max) break;
  }
  return out;
}
