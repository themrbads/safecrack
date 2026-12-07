// /me/stats: your own numbers, from the rollup's precomputed summary (no ticket scans).
// Needs the server sign-in; behind the `profiles` flag.

import { useState } from "react";
import "./profiles.css";
import { Link } from "react-router";
import { ApiError, type Stats, useProfile, useSeries, useStats } from "./api";
import { Bars, HourStrip, LineChart } from "./Charts";

const CONDITION = { calm: "Calm markets", normal: "Normal markets", wild: "Wild markets" } as const;

function SignInFirst() {
  return (
    <section className="page" aria-labelledby="ms-h">
      <header className="page-head">
        <h2 id="ms-h">Your stats</h2>
        <p>
          Sign in on the <Link to="/you">You tab</Link> to see your stats.
        </p>
      </header>
    </section>
  );
}

function Numbers({ s }: { s: Stats }) {
  return (
    <dl className="ledger profile-ledger">
      <div>
        <dt>Calls right</dt>
        <dd className="num">{s.accuracy.overall.pct == null ? "–" : `${s.accuracy.overall.pct}%`}</dd>
      </div>
      <div>
        <dt>Tickets</dt>
        <dd className="num">{s.totals.tickets}</dd>
      </div>
      <div>
        <dt>Perfect tickets</dt>
        <dd className="num">{s.totals.perfect}</dd>
      </div>
      <div>
        <dt>Streak now / best</dt>
        <dd className="num">
          {s.streak.current} / {s.streak.best}
        </dd>
      </div>
    </dl>
  );
}

export function MeStatsPage() {
  const me = useProfile("me");
  const stats = useStats("me", !!me.data);
  const [period, setPeriod] = useState<"week" | "day">("week");
  const accuracy = useSeries("me", "accuracy", period, !!me.data);
  const tickets = useSeries("me", "tickets", "day", !!me.data);

  if (me.error instanceof ApiError && me.error.status === 401) return <SignInFirst />;
  if (me.error) {
    return (
      <section className="page">
        <p className="note bad" role="alert">
          {me.error.message}
        </p>
      </section>
    );
  }
  const s = stats.data?.stats;
  const handle = me.data?.profile.handle;
  return (
    <section className="page profile" aria-labelledby="ms-h">
      <header className="page-head">
        <h2 id="ms-h">Your stats</h2>
        <p>
          Counted from settled vaults on chain. Updated every few minutes.{" "}
          {me.data && <Link to={`/u/${handle ?? me.data.profile.wallet}`}>See your public profile</Link>}
        </p>
      </header>
      {stats.isPending || me.isPending ? (
        <p className="fine">Loading your stats…</p>
      ) : !s || s.totals.tickets === 0 ? (
        <p className="empty">No settled tickets yet. Your stats start after your first vault settles.</p>
      ) : (
        <>
          <Numbers s={s} />

          {s.insights.strengths.length + s.insights.improvements.length > 0 && (
            <div className="insights">
              {s.insights.strengths.length > 0 && (
                <div>
                  <h3 className="sub-head">Going well</h3>
                  <ul className="plain-list">
                    {s.insights.strengths.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              )}
              {s.insights.improvements.length > 0 && (
                <div>
                  <h3 className="sub-head">Worth a look</h3>
                  <ul className="plain-list">
                    {s.insights.improvements.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="chart-head">
            <h3 className="sub-head" id="acc-label">
              Calls right over time
            </h3>
            <div className="seg" role="radiogroup" aria-labelledby="acc-label">
              {(
                [
                  ["week", "Weeks"],
                  ["day", "Days"],
                ] as const
              ).map(([v, label]) => (
                <label key={v}>
                  <input type="radio" name="acc-period" checked={period === v} onChange={() => setPeriod(v)} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
          <LineChart points={accuracy.data?.points ?? []} label={`Calls right per ${period}`} percent />

          <h3 className="sub-head">Tickets per day, last 30 days</h3>
          <LineChart points={tickets.data?.points ?? []} label="Tickets per day" />

          <div className="stat-grid">
            <div>
              <h3 className="sub-head">SOL and BTC</h3>
              <Bars
                rows={[
                  { label: "SOL calls", tally: s.accuracy.byAsset.SOL },
                  { label: "BTC calls", tally: s.accuracy.byAsset.BTC },
                  ...(s.accuracy.byAsset.pair.total ? [{ label: "SOL vs BTC", tally: s.accuracy.byAsset.pair }] : []),
                ]}
              />
            </div>
            <div>
              <h3 className="sub-head">YES and NO</h3>
              <Bars
                rows={[
                  { label: "YES calls", tally: s.tendencies.yes },
                  { label: "NO calls", tally: s.tendencies.no },
                ]}
              />
              {s.tendencies.yesShare != null && <p className="fine">You call YES {s.tendencies.yesShare}% of the time.</p>}
            </div>
            <div>
              <h3 className="sub-head">Market mood</h3>
              <Bars
                rows={(Object.keys(CONDITION) as (keyof typeof CONDITION)[]).map((c) => ({
                  label: CONDITION[c],
                  tally: s.accuracy.byCondition[c],
                }))}
              />
              <p className="fine">Calm and wild compare each vault's price moves with a typical 5 minutes.</p>
            </div>
            {Object.keys(s.accuracy.byMode).length > 1 && (
              <div>
                <h3 className="sub-head">By vault type</h3>
                <Bars rows={Object.entries(s.accuracy.byMode).map(([m, t]) => ({ label: m, tally: t }))} />
              </div>
            )}
          </div>

          <h3 className="sub-head">When you play (UTC)</h3>
          <HourStrip hours={s.accuracy.byHour} />

          <h3 className="sub-head">Consistency</h3>
          {s.consistency == null ? (
            <p className="empty">Shows after {s.consistencyMinTickets} settled tickets.</p>
          ) : (
            <p>
              Your weekly score moves by about <b className="num">{s.consistency}</b> points from week to week. Lower is steadier.
            </p>
          )}
          <p className="fine">
            Active {s.participation.activeWeeks} {s.participation.activeWeeks === 1 ? "week" : "weeks"}
            {s.participation.vaultsPerActiveWeek != null && `, about ${s.participation.vaultsPerActiveWeek} vaults a week`}.
          </p>
        </>
      )}
    </section>
  );
}
