// The standings and prize lists: one ListRow per player. The same rows work as a table on a
// desktop and as a stack on a phone, so there is no second layout.
import { Badge, List, ListRow } from "../../components/ui";
import { money, plural } from "../../lib/format";
import type { PrizeRow, StandingRow } from "./api";
import { ordinal } from "./logic";
import { Person } from "./parts";

const Rank = ({ n }: { n: number }) => <span className="tn-rank num">{n > 0 ? n : "–"}</span>;

function Tags({ row }: { row: { you: boolean; friend?: boolean } }) {
  return (
    <>
      {row.you && <Badge tone="ink">You</Badge>}
      {row.friend && !row.you && <Badge tone="outline">Friend</Badge>}
    </>
  );
}

export function StandingsList({ rows, label }: { rows: StandingRow[]; label: string }) {
  return (
    <List label={label}>
      {rows.map((r, i) => (
        <ListRow
          // biome-ignore lint/suspicious/noArrayIndexKey: the list has no stable id (a wallet is never sent)
          key={i}
          leading={<Rank n={r.rank} />}
          title={
            <span className="tn-title">
              <Person p={r.person} />
              <Tags row={r} />
            </span>
          }
          meta={`${plural(r.rounds, "vault")} · ${r.perfect} perfect`}
          trailing={<span className="tn-points num">{plural(r.points, "point")}</span>}
        />
      ))}
    </List>
  );
}

export function PrizeList({ rows }: { rows: PrizeRow[] }) {
  return (
    <List label="Prizes">
      {rows.map((r, i) => (
        <ListRow
          // biome-ignore lint/suspicious/noArrayIndexKey: the list has no stable id (a wallet is never sent)
          key={i}
          leading={<Rank n={r.rank} />}
          title={
            <span className="tn-title">
              <Person p={r.person} />
              <Tags row={r} />
            </span>
          }
          meta={`${ordinal(r.rank)} place`}
          trailing={
            <>
              {r.amount === null ? (
                <span className="tn-points">Amount hidden</span>
              ) : (
                <span className="tn-points num">{money(Number(r.amount))}</span>
              )}
              <Badge tone={r.claimed ? "hit" : "neutral"}>{r.claimed ? "Claimed" : "Not claimed yet"}</Badge>
            </>
          }
        />
      ))}
    </List>
  );
}
