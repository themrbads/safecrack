// /insights: what the crowd is doing and how it did (roadmap 6.1, 6.3, 6.4). Behind the
// `insights` flag; the Worker side is behind FEATURE_INSIGHTS.

import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { Link } from "react-router";
import { Pins } from "../../components/Pins";
import { track } from "../../lib/analytics";
import { plural, two } from "../../lib/format";
import { FIVE, yesShare } from "../../lib/game";
import { useGame } from "../../state/game";
import { useAccount } from "./useAccount";
import { exportUrl, getCompare, getCrowd, getHistory, type HistoryFilters, type HistoryItem, insightsBase, pctText } from "./api";
import { MarketPanel } from "../market/MarketPanel";
import { SplitBar, Sparkline } from "./charts";
import "./insights.css";

const DAYS = 30;
const maskOf = (p: string) => [...p].reduce((m, ch, i) => (ch === "Y" ? m | (1 << i) : m), 0);
const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function InsightsPage() {
  useEffect(() => track("insights_viewed"), []);
  return (
    <section className="page ins" aria-labelledby="ins-h">
      <header className="page-head">
        <h2 id="ins-h">Insights</h2>
        <p>How the crowd calls each vault, how often the majority is right, and every past vault to search and download.</p>
      </header>
      {!insightsBase && <p className="note">Insights need the Safecrack server. This build talks to the old round server.</p>}
      <div className="ins-cols">
        <div className="ins-col">
          <CrowdNow />
          <CrowdRecordCard />
        </div>
        <div className="ins-col">
          <CompareCard />
        </div>
      </div>
      <MarketPanel />
      <History />
    </section>
  );
}

/** The open vault's crowd, live from the game state (the VaultRoom keeps it fresh). */
function CrowdNow() {
  const { s } = useGame();
  const r = s.taking[0];
  return (
    <section className="ins-card" aria-labelledby="ins-now">
      <h3 id="ins-now" className="sub-head">
        Crowd on the open vault{r ? ` #${r.id}` : ""}
      </h3>
      {!r ? (
        <p className="empty">No vault is taking tickets right now.</p>
      ) : (
        <>
          <ol className="ins-legs">
            {s.pool.legs.map((leg, i) => {
              const yes = yesShare(r, i);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
                <li key={i}>
                  <span className="call-n num" aria-hidden="true">
                    {two(i)}
                  </span>
                  <span className="ins-q">{leg.label}?</span>
                  {yes === null ? <span className="fine">Shown from 3 tickets</span> : <SplitBar yesPct={yes} label={leg.label} />}
                </li>
              );
            })}
          </ol>
          <p className="fine">{plural(r.tickets, "ticket")} so far. The split is public until the lock, like the vault itself.</p>
        </>
      )}
    </section>
  );
}

function CrowdRecordCard() {
  const q = useQuery({ queryKey: ["insights", "crowd", DAYS], queryFn: () => getCrowd(DAYS), enabled: !!insightsBase, staleTime: 60_000 });
  const c = q.data;
  return (
    <section className="ins-card" aria-labelledby="ins-rec">
      <h3 id="ins-rec" className="sub-head">
        Crowd record · last {DAYS} days
      </h3>
      {q.isError && <p className="note bad">Couldn't load the crowd record: {(q.error as Error).message}</p>}
      {q.isPending && insightsBase && <p className="fine">Loading…</p>}
      {c && c.majority.total === 0 && <p className="empty">No settled vaults with tickets yet.</p>}
      {c && c.majority.total > 0 && (
        <>
          <dl className="ins-stats">
            <div>
              <dt>Majority right</dt>
              <dd className="num">{pctText(c.majority)}</dd>
              <dd className="fine">
                {c.majority.correct} of {plural(c.majority.total, "call")}
              </dd>
            </div>
            <div>
              <dt>Minority right</dt>
              <dd className="num">{pctText(c.minority)}</dd>
              <dd className="fine">{plural(c.ties, "tie")} left out</dd>
            </div>
            <div>
              <dt>70%+ agreed</dt>
              <dd className="num">{pctText(c.consensus)}</dd>
              <dd className="fine">right on {plural(c.consensus.total, "call")}</dd>
            </div>
            <div>
              <dt>Crowd ticket hit</dt>
              <dd className="num">{c.perfectRounds}</dd>
              <dd className="fine">of {plural(c.rounds, "vault")}</dd>
            </div>
          </dl>
          <Sparkline points={c.daily.map((d) => d.majority.pct)} label={`Majority right per day, ${c.daily.length} days`} />
          <ul className="ins-assets">
            {c.byAsset.map((a) => (
              <li key={a.asset}>
                <span>{a.asset === "pair" ? "SOL vs BTC" : a.asset}</span>
                <span className="num">{pctText(a.majority)}</span>
                <span className="fine">{plural(a.majority.total, "call")}</span>
              </li>
            ))}
          </ul>
          {c.byMode.length > 1 && (
            <ul className="ins-assets">
              {c.byMode.map((m) => (
                <li key={m.mode}>
                  <span>{m.mode}</span>
                  <span className="num">{pctText(m.majority)}</span>
                  <span className="fine">{plural(m.rounds, "vault")}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function CompareCard() {
  const { owner } = useGame();
  const account = useAccount();
  // Signed in: ask for "me", so a private profile still sees its own card. Otherwise look the
  // address up like anyone else (a private or hidden wallet then answers "not found").
  const who = account ? "me" : owner;
  const q = useQuery({
    queryKey: ["insights", "compare", who, account, DAYS],
    queryFn: () => getCompare(who, DAYS),
    enabled: !!insightsBase,
    staleTime: 60_000,
  });
  const c = q.data;
  return (
    <section className="ins-card" aria-labelledby="ins-cmp">
      <h3 id="ins-cmp" className="sub-head">
        You vs the crowd
      </h3>
      {q.isError && <p className="note bad">Couldn't compare: {(q.error as Error).message}</p>}
      {c && c.rounds === 0 && (
        <p className="empty">No settled tickets in the last {DAYS} days. Play a vault and come back after it settles.</p>
      )}
      {c && c.rounds > 0 && (
        <>
          <dl className="ins-stats ins-vs">
            <div>
              <dt>Your calls right</dt>
              <dd className="num">{pctText(c.you)}</dd>
              <dd className="fine">
                {c.you.correct} of {c.you.total}
              </dd>
            </div>
            <div>
              <dt>Crowd majority</dt>
              <dd className="num">{pctText(c.crowd)}</dd>
              <dd className="fine">same {plural(c.rounds, "vault")}</dd>
            </div>
          </dl>
          <p>
            You went with the majority on <b className="num">{c.withMajority.share ?? 0}%</b> of calls and were right on{" "}
            <b className="num">{pctText(c.withMajority)}</b> of those. Against it you hit{" "}
            <b className="num">
              {c.againstMajority.correct} of {c.againstMajority.total}
            </b>
            .
          </p>
          <p className="fine">
            {plural(c.tickets, "ticket")}, {c.perfectTickets} with all five right. Tied calls ({c.tieCalls}) count for you but not for
            either side.
          </p>
        </>
      )}
      <ul className="ins-soon" aria-label="More comparisons">
        <li>Players you follow · coming soon</li>
        <li>Your community · coming soon</li>
        <li>Tournament field · coming soon</li>
      </ul>
    </section>
  );
}

const EMPTY_FILTERS: HistoryFilters = { from: "", to: "", result: "", crowd: "", market: "", q: "" };

function History() {
  const { s } = useGame();
  const [draft, setDraft] = useState<HistoryFilters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<HistoryFilters>(EMPTY_FILTERS);
  const q = useInfiniteQuery({
    queryKey: ["insights", "history", filters],
    queryFn: ({ pageParam }) => getHistory(filters, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !!insightsBase,
    placeholderData: keepPreviousData,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const set = (k: keyof HistoryFilters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFilters(draft);
    track("insights_searched", {
      has_dates: !!(draft.from || draft.to),
      has_result: !!draft.result,
      crowd: draft.crowd || null,
      market: draft.market || null,
      has_keyword: !!draft.q,
    });
  };
  return (
    <section className="ins-card ins-history" aria-labelledby="ins-hist">
      <h3 id="ins-hist" className="sub-head">
        Vault history
      </h3>
      <form className="ins-filters" onSubmit={submit} aria-label="Search past vaults">
        <label>
          <span>From</span>
          <input type="date" value={draft.from} onChange={set("from")} />
        </label>
        <label>
          <span>To</span>
          <input type="date" value={draft.to} onChange={set("to")} />
        </label>
        <label>
          <span>Calls about</span>
          <input type="search" placeholder="SOL, BTC, beats…" maxLength={48} value={draft.q} onChange={set("q")} />
        </label>
        <label>
          <span>Outcome</span>
          <input
            placeholder="Y?N??"
            maxLength={5}
            pattern="[YNyn?]{5}"
            title="Five of Y, N or ? (any), call 1 first"
            value={draft.result}
            onChange={set("result")}
          />
        </label>
        <label>
          <span>Crowd</span>
          <select value={draft.crowd} onChange={set("crowd")}>
            <option value="">Any</option>
            <option value="wrong">Majority missed a call</option>
            <option value="right">Majority got every call</option>
          </select>
        </label>
        <label>
          <span>Prices</span>
          <select value={draft.market} onChange={set("market")}>
            <option value="">Any</option>
            <option value="calm">Calm</option>
            <option value="normal">Normal</option>
            <option value="wild">Wild</option>
          </select>
        </label>
        <div className="row-actions">
          <button type="submit" className="btn btn-small">
            Search
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => {
              setDraft(EMPTY_FILTERS);
              setFilters(EMPTY_FILTERS);
            }}
          >
            Clear
          </button>
        </div>
      </form>
      {q.isError && <p className="note bad">Couldn't search: {(q.error as Error).message}</p>}
      {q.isSuccess && items.length === 0 && <p className="empty">No vaults match. Try a wider date range or fewer filters.</p>}
      <ol className="ins-rows">
        {items.map((r) => (
          <HistoryRow key={r.address} r={r} labels={s.pool.legs.map((l) => l.label)} />
        ))}
      </ol>
      {q.hasNextPage && (
        <button type="button" className="btn btn-ghost btn-small" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? "Loading…" : "More vaults"}
        </button>
      )}
      <div className="ins-export">
        <p className="fine">
          Download the vaults in this date range (or the last 30 days). Up to 5,000 rows per file; public chain data, free to reuse (CC0).{" "}
          <a href={`${insightsBase ?? ""}/exports/schema`} target="_blank" rel="noreferrer">
            What each column means
          </a>
        </p>
        <div className="row-actions">
          {(["rounds", "crowd", "prices"] as const).flatMap((d) =>
            (["csv", "json"] as const).map((f) => (
              <a
                key={`${d}.${f}`}
                className="btn btn-ghost btn-small"
                href={exportUrl(d, f, filters)}
                download
                onClick={() => track("export_clicked", { dataset: d, format: f })}
              >
                {d === "rounds" ? "Vaults" : d === "crowd" ? "Crowd" : "Prices"} .{f}
              </a>
            )),
          )}
        </div>
      </div>
    </section>
  );
}

function HistoryRow({ r, labels }: { r: HistoryItem; labels: string[] }) {
  return (
    <li className="ins-row">
      <Link to={`/vault/${r.roundId ?? r.address}`} className="ins-row-id">
        Vault #{r.roundId ?? "?"}
      </Link>
      <span className="fine">{when(r.lockTs)}</span>
      <span className="ins-row-out">
        {r.result ? (
          <Pins picks={maskOf(r.result)} small labels={labels} />
        ) : (
          <span className="fine">{r.state === "void" ? "Cancelled" : "Not settled"}</span>
        )}
      </span>
      <span className="ins-row-crowd">
        {plural(r.tickets, "ticket")}
        {r.calls ? ` · majority ${r.majorityRight}/${r.calls}` : ""}
      </span>
      <span className="ins-row-tags">
        {r.crowdWrong === true && <span className="ins-tag">Crowd missed</span>}
        {r.crowdWrong === false && r.calls ? <span className="ins-tag ok">Crowd swept</span> : null}
        {r.market && <span className="ins-tag">{r.market}</span>}
      </span>
      <span className="visually-hidden">{FIVE.map((i) => `${labels[i] ?? `call ${i + 1}`}: yes ${r.yesPct[i] ?? "–"}%`).join("; ")}</span>
    </li>
  );
}
