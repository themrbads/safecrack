// /leaderboard: period tabs, a metric switch, your rank pinned, rows linking to /u/:handle.
// A list on phones and a table on wider screens (one <table>, restyled by CSS).
// Behind the `leaderboards` flag; with it off the route shows the placeholder.

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useFlag } from "../../lib/flags";
import { plural, short } from "../../lib/format";
import { Placeholder } from "../placeholders/Placeholder";
import {
  appealFlag,
  type BoardRow,
  type ExcludedTail,
  fetchBoard,
  fetchMyRank,
  METRICS,
  type MetricId,
  type MyRank,
  PERIODS,
  type PeriodId,
  scoreText,
  updatedAgo,
} from "./api";
import { RankChip } from "./RankChip";
import "./leaderboards.css";

const isPeriod = (v: string | null): v is PeriodId => PERIODS.some((p) => p.id === v);
const isMetric = (v: string | null): v is MetricId => METRICS.some((m) => m.id === v);

export function LeaderboardPage() {
  const on = useFlag("leaderboards");
  if (!on) return <Placeholder title="Leaderboard" what="The leaderboard" />;
  return <Boards />;
}

/** Hidden wallets and private profiles come without a name; the row still counts. */
const nameOf = (r: Pick<BoardRow, "handle" | "displayName" | "wallet">) =>
  r.displayName || (r.handle ? `@${r.handle}` : r.wallet ? short(r.wallet) : "Private player");

function Boards() {
  const [params, setParams] = useSearchParams();
  const period: PeriodId = isPeriod(params.get("period")) ? (params.get("period") as PeriodId) : "weekly";
  let metric: MetricId = isMetric(params.get("metric")) ? (params.get("metric") as MetricId) : "accuracy";
  if (metric === "improved" && period === "all") metric = "accuracy";
  const scope = params.get("scope") ?? "global";
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.set(k, v);
        return next;
      },
      { replace: true },
    );

  const board = useQuery({
    queryKey: ["board", scope, period, metric],
    queryFn: () => fetchBoard(scope, period, metric),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const mine = useQuery({
    queryKey: ["my-rank", scope, period, metric],
    queryFn: () => fetchMyRank(scope, period, metric),
    retry: false,
    staleTime: 60_000,
  });
  const info = METRICS.find((m) => m.id === metric) ?? METRICS[0];
  const data = board.data;
  // The board never says whose row is whose. Your rank comes from /me, and the row with that rank is you.
  const myRank = mine.data?.inTop ? mine.data.rank : null;
  const myRow = myRank == null ? null : (data?.items.find((r) => r.rank === myRank) ?? null);

  return (
    <section className="page lb" aria-labelledby="lb-h">
      <header className="page-head">
        <h2 id="lb-h">Leaderboard</h2>
        <p>Ranked on settled vaults. Accuracy needs {data?.minCalls ?? 20} calls in the period, so a lucky ticket or two can't top it.</p>
      </header>

      <div className="lb-controls">
        <div className="seg" role="radiogroup" aria-label="Period">
          {PERIODS.map((p) => (
            <label key={p.id}>
              <input type="radio" name="lb-period" value={p.id} checked={period === p.id} onChange={() => set("period", p.id)} />
              <span>{p.label}</span>
            </label>
          ))}
        </div>
        <label className="lb-metric">
          <span className="label">Rank by</span>
          <select value={metric} onChange={(e) => set("metric", e.target.value)}>
            {METRICS.filter((m) => !(m.id === "improved" && period === "all")).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="fine lb-hint">{info.hint}.</p>

      <BoardStatus loading={board.isPending} error={board.error} computedAt={data?.computedAt ?? null} stale={!!data?.stale} />

      <ExcludedTails tails={mine.data?.excludedTails ?? []} />

      <MyRow metric={metric} period={period} row={myRow} me={mine.data ?? null} minCalls={data?.minCalls ?? 20} />

      {data && data.items.length === 0 && (
        <div className="lb-empty">
          <b>Not enough calls yet.</b>
          <p>
            Nobody has {data.minCalls} settled calls in this period. Four tickets put you on the board.
            {data.totals.players > 0 && ` ${plural(data.totals.players, "player")} so far.`}
          </p>
          <Link to="/" className="btn btn-ghost">
            Set five calls
          </Link>
        </div>
      )}

      {data && data.items.length > 0 && (
        <table className="lb-table">
          <caption className="visually-hidden">
            {info.label}, {PERIODS.find((p) => p.id === period)?.label}
          </caption>
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Player</th>
              <th scope="col">{info.label}</th>
              <th scope="col">Calls right</th>
              <th scope="col">Tickets</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((r) => (
              <tr key={r.rank} className={r.rank === myRank ? "is-me" : undefined}>
                <td className="lb-rank num">{r.rank}</td>
                <td className="lb-player">
                  {r.href ? <Link to={r.href}>{nameOf(r)}</Link> : <span>{nameOf(r)}</span>}
                  {r.rank === myRank && <span className="lb-you">You</span>}
                </td>
                <td className="lb-score num">{scoreText(metric, r)}</td>
                <td className="lb-calls num">
                  {r.correct}/{r.calls}
                </td>
                <td className="lb-tickets num">{r.tickets}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {data && data.totals.players > 0 && (
        <p className="fine lb-totals">
          {plural(data.totals.players, "player")} · {plural(data.totals.tickets, "ticket")}
          {data.totals.accuracy != null && ` · ${Math.round(data.totals.accuracy * 100)}% of calls right overall`}
        </p>
      )}
      <p className="fine lb-foot">
        Rankings are for show and never pay anyone. Tickets live on chain, so anyone can check these numbers; you can hide your row from the
        boards in your profile.
      </p>
    </section>
  );
}

function BoardStatus({
  loading,
  error,
  computedAt,
  stale,
}: {
  loading: boolean;
  error: Error | null;
  computedAt: number | null;
  stale: boolean;
}) {
  if (loading) return <p className="fine lb-status">Loading the board…</p>;
  if (error) return <p className="note bad">Couldn't load the board: {error.message}</p>;
  if (computedAt == null) return null;
  return (
    <p className={`fine lb-status${stale ? " is-stale" : ""}`} role="status">
      {stale ? `Newer vaults are still being counted. Last updated ${updatedAgo(computedAt)}.` : `Updated ${updatedAgo(computedAt)}`}
    </p>
  );
}

/** Your own place, pinned above the rows. */
function MyRow({
  metric,
  period,
  row,
  me,
  minCalls,
}: {
  metric: MetricId;
  period: PeriodId;
  row: BoardRow | null;
  me: MyRank | null;
  minCalls: number;
}) {
  let body: React.ReactNode;
  if (row) {
    body = (
      <>
        <RankChip rank={row.rank} period={period} />
        <span className="num">{scoreText(metric, row)}</span>
        <span className="fine">
          {row.correct} of {row.calls} calls right
        </span>
      </>
    );
  } else if (me && me.callsNeeded > 0) {
    body = (
      <span>
        {me.calls === 0 ? "No settled calls yet in this period." : `${me.calls} calls so far.`} {me.callsNeeded} more to be ranked (
        {minCalls} needed).
      </span>
    );
  } else if (me) {
    body = (
      <>
        <RankChip rank={me.rank} period={period} approx={me.approx} />
        <span className="fine">
          {me.correct} of {me.calls} calls right
          {me.approx && me.outOf ? ` · ${me.outOf} ranked players` : ""}
        </span>
      </>
    );
  } else {
    return null;
  }
  return (
    <section className="lb-me" aria-label="Your rank">
      <span className="label">You</span>
      {body}
    </section>
  );
}

/** Tails left out of your rank, with a way to ask for a second look. */
function ExcludedTails({ tails }: { tails: ExcludedTail[] }) {
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const first = tails.find((t) => t.appealed_at == null && !sent.has(t.id));
  if (tails.length === 0) return null;
  const send = async (id: number) => {
    setError(null);
    try {
      await appealFlag(id, note.trim());
      setSent((s) => new Set(s).add(id));
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="lb-excluded note" aria-label="Tails that don't count">
      <b>{plural(tails.length, "tail")} left out of your rank.</b>
      <p className="fine">
        Tickets you copied from a wallet that looks linked to yours don't count toward the boards. They're still yours on chain. If this is
        wrong, tell us why and we'll look.
      </p>
      {first ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(first.id);
          }}
        >
          <label className="label" htmlFor="lb-appeal">
            Why this is wrong
          </label>
          <textarea id="lb-appeal" value={note} maxLength={280} rows={2} onChange={(e) => setNote(e.target.value)} />
          <button className="btn btn-ghost" type="submit" disabled={note.trim().length === 0}>
            Ask for a review
          </button>
        </form>
      ) : (
        <p className="fine">Your note is in. We'll look at it.</p>
      )}
      {error && <p className="note bad">{error}</p>}
    </section>
  );
}
