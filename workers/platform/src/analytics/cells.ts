// Small-cell suppression (ADR 0027, decision 3). A breakdown cell with fewer than MIN_CELL
// players is never written under its own name: it is merged into "other". When the merged
// group is still under MIN_CELL players it is dropped, so "other" can't single anyone out either.
// `players` of the merged group is the sum over its cells (a player in two merged cells counts
// twice, which only ever makes the group look bigger by a little; the cells are per day).
import { ANALYTICS_MIN_CELL, ANALYTICS_OTHER } from "@safecrack/shared";

export interface Cell {
  key: string;
  players: number;
}

/** Maps each cell key to the dim it is written under, or null when it must not be written. */
export function cellDims(
  cells: readonly Cell[],
  min = ANALYTICS_MIN_CELL,
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  let otherPlayers = 0;
  const small: string[] = [];
  for (const c of cells) {
    if (c.players >= min) out.set(c.key, c.key);
    else {
      small.push(c.key);
      otherPlayers += c.players;
    }
  }
  const other = otherPlayers >= min ? ANALYTICS_OTHER : null;
  for (const k of small) out.set(k, other);
  return out;
}
