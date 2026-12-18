// Owned by workstream: head-to-head. Reads the hourly challenge_board rollup as API rows.
import { type BoardRow, STAKE_DECIMALS } from "@safecrack/shared/challenges";
import type { Env } from "../lib/env";
import { getProfileCards } from "../profiles/cards";
import { anonymous } from "./views";

export async function boardRows(env: Pick<Env, "DB">, limit: number): Promise<BoardRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT wallet, wins, settled, won FROM challenge_board
       ORDER BY wins DESC, (wins * 1.0 / settled) DESC, settled ASC LIMIT ?`,
  )
    .bind(limit)
    .all<{ wallet: string; wins: number; settled: number; won: number }>();
  const cards = await getProfileCards(
    env,
    results.map((r) => r.wallet),
  );
  const rows: BoardRow[] = [];
  for (const r of results) {
    const card = cards.get(r.wallet);
    // The rollup leaves hidden players out; a player who hid since then is dropped here too.
    if (!card || card.hideFromBoards) continue;
    rows.push({
      rank: rows.length + 1,
      // A private profile shows its numbers and nothing else (same rule as the vault leaderboard).
      card: anonymous(card, true) as BoardRow["card"],
      wins: r.wins,
      settled: r.settled,
      winRate: r.settled ? r.wins / r.settled : 0,
      won: r.won / 10 ** STAKE_DECIMALS,
    });
  }
  return rows;
}
