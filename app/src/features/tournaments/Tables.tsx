// The standings and prize tables. One <table> each, a list on phones (the leaderboard's CSS).
import { money, plural } from "../../lib/format";
import type { PrizeRow, StandingRow } from "./api";
import { ordinal } from "./logic";
import { Person } from "./parts";

function YouTag({ row }: { row: { you: boolean; friend?: boolean } }) {
  return (
    <>
      {row.you && <span className="lb-you">You</span>}
      {row.friend && !row.you && <span className="badge tn-friend">Friend</span>}
    </>
  );
}

export function StandingsTable({ rows, caption, dim }: { rows: StandingRow[]; caption: string; dim?: boolean }) {
  return (
    <table className={`lb-table${dim ? " tn-dim" : ""}`}>
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Rank</th>
          <th scope="col">Player</th>
          <th scope="col">Points</th>
          <th scope="col">Vaults</th>
          <th scope="col">Perfect</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.rank}-${r.person.handle ?? r.person.displayName ?? r.points}-${r.rounds}`} className={r.you ? "is-me" : undefined}>
            <td className="lb-rank num">{r.rank > 0 ? r.rank : "–"}</td>
            <td className="lb-player">
              <Person p={r.person} />
              <YouTag row={r} />
            </td>
            <td className="lb-score num">{r.points}</td>
            <td className="tn-col num">{r.rounds}</td>
            <td className="tn-col num">{r.perfect}</td>
            <td className="tn-sub">
              {plural(r.rounds, "vault")} · {r.perfect} perfect
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PrizeTable({ rows }: { rows: PrizeRow[] }) {
  return (
    <table className="lb-table">
      <caption className="visually-hidden">Prizes</caption>
      <thead>
        <tr>
          <th scope="col">Place</th>
          <th scope="col">Player</th>
          <th scope="col">Prize</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.rank}-${r.amount}-${r.person.handle ?? r.person.displayName ?? ""}`} className={r.you ? "is-me" : undefined}>
            <td className="lb-rank num">{r.rank}</td>
            <td className="lb-player">
              <Person p={r.person} />
              <YouTag row={r} />
            </td>
            <td className="lb-score num">{money(Number(r.amount))}</td>
            <td className="tn-col">{r.claimed ? "Claimed" : "Not claimed yet"}</td>
            <td className="tn-sub">
              {ordinal(r.rank)} place · {r.claimed ? "claimed" : "not claimed yet"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
