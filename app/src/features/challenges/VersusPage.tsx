// /vs/:a/:b: the record between two players (and /vs/:a: one player's duel record). Handles only,
// so a hidden wallet never appears in the address bar. Public; behind the `head_to_head` flag.
import { challengePath, type RecordView, type VersusView } from "@safecrack/shared/challenges";
import { useParams } from "react-router";
import {
  Badge,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  Page,
  PageHeader,
  Skeleton,
  SkeletonGroup,
  Stat,
  StatGrid,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { useRecord, useVersus } from "./api";
import { Gate } from "./Gate";
import { sideName, StatusBadge, stakeText, Who } from "./parts";
import "./challenges.css";

export function VersusPage() {
  const { a = "", b } = useParams();
  return <Gate title="Head to head">{() => (b ? <Pair a={a} b={b} /> : <One handle={a} />)}</Gate>;
}

const loading = (
  <SkeletonGroup label="Loading the record">
    <Skeleton h={120} block />
    <Skeleton h={64} block />
  </SkeletonGroup>
);

function Pair({ a, b }: { a: string; b: string }) {
  const q = useVersus(a, b);
  return (
    <Page width="narrow">
      <PageHeader title={`@${a} vs @${b}`} back={{ to: "/challenges", label: "Duels" }} />
      {q.isPending ? (
        loading
      ) : q.isError ? (
        <ErrorState onRetry={() => void q.refetch()}>{q.error.message}</ErrorState>
      ) : (
        <PairBody v={q.data} />
      )}
    </Page>
  );
}

function PairBody({ v }: { v: VersusView }) {
  if (!v.settled)
    return (
      <EmptyState icon="Live" title="No settled duels yet">
        Refunded duels don't count. Once they have both linked and a vault settles, the record shows here.
      </EmptyState>
    );
  return (
    <>
      <div className="duel-versus">
        <Who card={v.a} />
        <span className="duel-vs num" role="img" aria-label={`${v.winsA} to ${v.winsB}`}>
          {v.winsA}–{v.winsB}
        </span>
        <Who card={v.b} />
      </div>
      <StatGrid>
        <Stat label="Duels" value={v.settled} />
        <Stat label="Ties" value={v.ties} />
        <Stat
          label="Rivalry"
          value={v.rivalry ? "Yes" : "Not yet"}
          hint={v.rivalry ? "Three or more duels, never far apart" : "Needs 3 close duels"}
          tone={v.rivalry ? "signal" : undefined}
        />
      </StatGrid>
      <h2 className="label">Latest</h2>
      <List label="Latest duels">
        {v.recent.map((c) => (
          <ListRow
            key={c.id}
            to={challengePath(c.id)}
            title={`${sideName(c.challenger)} vs ${sideName(c.opponent)}`}
            meta={stakeText(c.stake)}
            trailing={<StatusBadge status={c.status} />}
          />
        ))}
      </List>
    </>
  );
}

function One({ handle }: { handle: string }) {
  const q = useRecord(handle);
  return (
    <Page width="narrow">
      <PageHeader title={`@${handle} in duels`} back={{ to: "/challenges", label: "Duels" }} />
      {q.isPending ? (
        loading
      ) : q.isError ? (
        <ErrorState onRetry={() => void q.refetch()}>{q.error.message}</ErrorState>
      ) : (
        <RecordBody r={q.data} />
      )}
    </Page>
  );
}

function RecordBody({ r }: { r: RecordView }) {
  if (!r.settled)
    return (
      <EmptyState icon="Live" title="No settled duels yet">
        Refunded duels aren't counted.
      </EmptyState>
    );
  return (
    <>
      <Who card={r.card} />
      <StatGrid>
        <Stat label="Record" value={`${r.wins}–${r.losses}–${r.ties}`} hint={plural(r.settled, "duel")} />
        <Stat
          label="Streak"
          value={r.streak === 0 ? "None" : r.streak > 0 ? `${r.streak} won` : `${-r.streak} lost`}
          tone={r.streak > 1 ? "hit" : undefined}
        />
        <Stat label="Won" value={stakeText(r.won)} hint={`${stakeText(r.staked)} staked`} />
      </StatGrid>
      <Badge tone="outline">Last 200 duels</Badge>
    </>
  );
}
