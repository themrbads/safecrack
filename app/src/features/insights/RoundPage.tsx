// /vault/:roundId with the insights flag on: one vault's questions, price path, crowd split and
// how it moved before the lock, the outcome, and your ticket if you had one.

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { Pins } from "../../components/Pins";
import { track } from "../../lib/analytics";
import { plural, two, usdc } from "../../lib/format";
import { useFlag } from "../../lib/flags";
import { useGame } from "../../state/game";
import { useAccount } from "./useAccount";
import { bps, getRound, insightsBase, price, type RoundDetail } from "./api";
import { MarketPanel } from "../market/MarketPanel";
import { SentimentCurve, SplitBar } from "./charts";
import "./insights.css";

const STATE_TEXT = { open: "Open", settled: "Settled", void: "Cancelled" } as const;

export function RoundPage() {
  const { s } = useGame();
  const account = useAccount();
  const id = useParams().roundId ?? "";
  const assistantOn = useFlag("ai_assistant");
  useEffect(() => {
    track("round_viewed", { round_id: id });
  }, [id]);
  const q = useQuery({
    queryKey: ["insights", "round", id, s.pool.address, account],
    queryFn: () => getRound(id, s.pool.address, !!account),
    enabled: !!insightsBase && /^\w{1,44}$/.test(id),
    staleTime: 15_000,
  });
  const r = q.data;
  return (
    <section className="page ins" aria-labelledby="rp-h">
      <header className="page-head">
        <h2 id="rp-h">
          Vault #{r?.roundId ?? id}{" "}
          {r && (
            <span className={`chip chip-${r.state === "open" ? "open" : r.state === "void" ? "cancelled" : "paid"}`}>
              {STATE_TEXT[r.state]}
            </span>
          )}
        </h2>
        {r?.lockTs ? (
          <p>
            Locked {new Date(r.lockTs * 1000).toLocaleString()} · {plural(r.crowd.tickets, "ticket")}
            {r.outcome.pot ? ` · pot ${usdc(Number(r.outcome.pot))} play-USDC` : ""}
          </p>
        ) : null}
      </header>
      {q.isError && <p className="note bad">Couldn't load this vault: {(q.error as Error).message}</p>}
      {q.isPending && insightsBase && <p className="fine">Loading…</p>}
      {r && <Detail r={r} />}
      <MarketPanel roundId={Number(id)} />
      <p>
        <Link to="/insights">All vaults</Link> · <Link to="/">Back to the open vault</Link>
        {assistantOn && /^\d{1,19}$/.test(id) && (
          <>
            {" "}
            · <Link to={`/assistant?q=${encodeURIComponent(`What happened in round ${id}?`)}`}>Ask about this vault</Link>
          </>
        )}
      </p>
    </section>
  );
}

function Detail({ r }: { r: RoundDetail }) {
  const labels = r.questions.map((q) => q.label);
  const settled = r.outcome.resultMask != null;
  return (
    <div className="ins-cols">
      <div className="ins-col">
        <section className="ins-card" aria-labelledby="rp-calls">
          <h3 id="rp-calls" className="sub-head">
            The five calls and the crowd
          </h3>
          <ol className="ins-legs">
            {r.questions.map((qn, i) => {
              const leg = r.crowd.legs[i];
              return (
                <li key={qn.n}>
                  <span className="call-n num" aria-hidden="true">
                    {two(i)}
                  </span>
                  <span className="ins-q">
                    {qn.label}?{qn.result && <b className={`ins-ans ${qn.result}`}> {qn.result === "yes" ? "Yes" : "No"}</b>}
                    {leg?.majorityRight === true && <span className="ins-tag ok">crowd right</span>}
                    {leg?.majorityRight === false && <span className="ins-tag">crowd wrong</span>}
                  </span>
                  <SplitBar yesPct={leg?.yesPct ?? null} majority={leg?.majority} label={qn.label} />
                </li>
              );
            })}
          </ol>
          {settled && r.crowd.calls ? (
            <p className="fine">
              The majority got {r.crowd.majorityRight} of {plural(r.crowd.calls, "call")} right
              {r.crowd.calls < 5 ? " (tied calls left out)" : ""}.
            </p>
          ) : null}
        </section>
        <section className="ins-card" aria-labelledby="rp-curve">
          <h3 id="rp-curve" className="sub-head">
            How the crowd moved before the lock
          </h3>
          <SentimentCurve curve={r.crowd.curve} labels={labels} />
          {r.crowd.shift.early > 0 && r.crowd.shift.late > 0 && (
            <p className="fine">
              Late tickets (last 15 minutes, {r.crowd.shift.late}) against early ones ({r.crowd.shift.early}):{" "}
              {r.crowd.shift.shift.map((d, i) => `call ${i + 1} ${d === null ? "–" : `${d > 0 ? "+" : ""}${d} pts yes`}`).join(", ")}.
            </p>
          )}
        </section>
      </div>
      <div className="ins-col">
        <section className="ins-card" aria-labelledby="rp-out">
          <h3 id="rp-out" className="sub-head">
            Outcome
          </h3>
          {r.outcome.resultMask != null ? (
            <>
              <Pins picks={r.outcome.resultMask} labels={labels} />
              <p>
                {r.outcome.winners
                  ? `${plural(r.outcome.winners, "ticket")} paid${r.outcome.paidScore != null && r.outcome.paidScore < 5 ? ` at ${r.outcome.paidScore} of 5` : ""}.`
                  : "Nobody was paid; the pot rolled over."}
              </p>
            </>
          ) : (
            <p className="empty">{r.state === "void" ? "This vault was cancelled and tickets refunded." : "Not settled yet."}</p>
          )}
        </section>
        <section className="ins-card" aria-labelledby="rp-px">
          <h3 id="rp-px" className="sub-head">
            Prices, lock to end
          </h3>
          {r.prices.length === 0 ? (
            <p className="empty">No prices recorded yet.</p>
          ) : (
            <ul className="ins-assets">
              {r.prices.map((p) => (
                <li key={p.feed}>
                  <span>{p.asset}</span>
                  <span className="num">
                    {p.start ? price(p.start.value) : "–"} → {p.end ? price(p.end.value) : "–"}
                  </span>
                  <span className="num fine">{bps(p.moveBps)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="ins-card" aria-labelledby="rp-mine">
          <h3 id="rp-mine" className="sub-head">
            Your ticket
          </h3>
          {r.mine.length === 0 ? (
            <p className="empty">You had no ticket in this vault.</p>
          ) : (
            <ul className="ins-mine">
              {r.mine.map((t) => (
                <li key={t.address}>
                  <Pins picks={t.picks} result={r.outcome.resultMask} labels={labels} />
                  <span className="fine">
                    {t.score != null ? `${t.score} of 5 right` : "Waiting for the result"}
                    {t.outcome ? ` · ${t.outcome}` : ""}
                    {t.payout && t.payout !== "0" ? ` · ${usdc(Number(t.payout))} play-USDC` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
