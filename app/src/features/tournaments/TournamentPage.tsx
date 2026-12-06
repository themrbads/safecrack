// /t/:tournament: the public page of one tournament. Works signed out; signing up, "how you
// scored" and the friends hint need the session. Countdowns tick on the app clock.
import { roomIdFor } from "@safecrack/shared/chat";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { money, plural } from "../../lib/format";
import { useNow } from "../../state/clock";
import { ReportButton } from "../safety/ReportButton";
import { getMyScoring, getStandings, getTournament, TournamentError, type TournamentDetail } from "./api";
import { entryWords, ordinal, prizeSplit, prizeText, rulesWords, timeLines, when } from "./logic";
import { Checks, RegisterSheet } from "./RegisterSheet";
import { StandingsTable } from "./Tables";
import { Back, Gate, KindBadge, LoadError, Loading, StatusChip } from "./parts";
import { short } from "../../lib/format";

export function TournamentPage() {
  return (
    <Gate>
      <Detail />
    </Gate>
  );
}

function Detail() {
  const id = useParams().tournament ?? "";
  const now = useNow();
  const q = useQuery({
    queryKey: ["tournament", id],
    queryFn: () => getTournament(id),
    refetchInterval: 30_000,
    retry: false,
  });

  if (q.isPending)
    return (
      <section className="page tn">
        <Back to="/t">All tournaments</Back>
        <Loading what="the tournament" />
        <div className="sk tn-sk" aria-hidden="true" />
      </section>
    );
  if (q.error instanceof TournamentError && q.error.status === 404)
    return (
      <section className="page tn">
        <Back to="/t">All tournaments</Back>
        <div className="lb-empty">
          <b>We can't find that tournament.</b>
          <p>It may have ended a while ago, or the link is wrong.</p>
          <Link to="/t" className="btn btn-ghost">
            See all tournaments
          </Link>
        </div>
      </section>
    );
  if (q.isError)
    return (
      <section className="page tn">
        <Back to="/t">All tournaments</Back>
        <LoadError what="the tournament" error={q.error} retry={() => void q.refetch()} />
      </section>
    );
  return <Body d={q.data} now={now} />;
}

function Body({ d, now }: { d: TournamentDetail; now: number }) {
  const { tournament: t, you, announcements } = d;
  const [sheet, setSheet] = useState(false);
  const lines = timeLines(t, now);
  const canJoin = (t.status === "open" || t.status === "live") && t.registerUntil > now && now < t.endsAt;
  const over = t.status === "scoring" || t.status === "paid";
  const top = useQuery({ queryKey: ["tournament", t.id, "top"], queryFn: () => getStandings(t.id), retry: false, staleTime: 15_000 });
  const mine = useQuery({
    queryKey: ["tournament", t.id, "me"],
    queryFn: () => getMyScoring(t.id),
    enabled: you.registered && (t.status === "live" || over),
    retry: false,
    staleTime: 30_000,
  });
  const ranked = (top.data?.rows ?? []).filter((r) => r.qualified);
  const friends = (top.data?.rows ?? []).filter((r) => r.friend).length;
  let room: string | null = null;
  try {
    room = roomIdFor("tournament", t.id);
  } catch {
    room = null;
  }
  const splits = prizeSplit(t.prizeTotal, t.prizeShares).filter((s) => s.amount !== "0");

  return (
    <section className="page tn" aria-labelledby="tn-h">
      <Back to="/t">All tournaments</Back>
      <header className="page-head">
        <span className="tn-meta">
          <KindBadge kind={t.kind} />
          <StatusChip status={t.status} />
        </span>
        <h2 id="tn-h">{t.title}</h2>
        {t.description && <p>{t.description}</p>}
        <p className="tn-clock num" role="timer" aria-live="off">
          {lines[0]}
        </p>
        {lines[1] && <p className="fine">{lines[1]}</p>}
      </header>

      {t.status === "cancelled" ? (
        <p className="note">This tournament was cancelled. Nobody is charged, and no prizes are paid.</p>
      ) : (
        <div className="row-actions tn-actions">
          {you.registered ? (
            <span className="chip chip-paid">You're in</span>
          ) : (
            canJoin && (
              <button type="button" className="btn btn-primary" onClick={() => setSheet(true)}>
                Register
              </button>
            )
          )}
          <Link className="btn btn-ghost" to={`/t/${t.id}/standings`}>
            Standings
          </Link>
          {t.prizeTotal !== "0" && (
            <Link className="btn btn-ghost" to={`/t/${t.id}/prizes`}>
              Prizes
            </Link>
          )}
        </div>
      )}

      <dl className="receipt-list">
        <div>
          <dt>Prize</dt>
          <dd className="num">{t.prizeTotal === "0" ? "Points only, no cash prize" : `Pot ${prizeText(t.prizeTotal)}`}</dd>
        </div>
        <div>
          <dt>Players</dt>
          <dd className="num">{t.maxEntrants ? `${t.entrants} of ${t.maxEntrants}` : t.entrants}</dd>
        </div>
        <div>
          <dt>Starts</dt>
          <dd className="num">{when(t.startsAt)}</dd>
        </div>
        <div>
          <dt>Ends</dt>
          <dd className="num">{when(t.endsAt)}</dd>
        </div>
        <div>
          <dt>Sign-up closes</dt>
          <dd className="num">{when(t.registerUntil)}</dd>
        </div>
        <div>
          <dt>Who can join</dt>
          <dd>{entryWords(t.entry).join(" · ")}</dd>
        </div>
      </dl>

      {!you.registered && canJoin && you.checks.length > 0 && (
        <>
          <h3 className="sub-head">Can you join?</h3>
          <Checks checks={you.checks} />
        </>
      )}

      <h3 className="sub-head">How scoring works</h3>
      <ul className="tn-rules">
        {rulesWords(t.rules).map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>

      {announcements.length > 0 && (
        <>
          <h3 className="sub-head">Announcements</h3>
          <ul className="cm-list">
            {announcements.map((a) => (
              <li key={a.id} className="cm-announce">
                <span>{a.text}</span>
                <span className="fine">{when(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className="sub-head">Top of the table</h3>
      {top.isPending && <Loading what="standings" />}
      {top.isError && <LoadError what="standings" error={top.error} retry={() => void top.refetch()} />}
      {top.data && ranked.length === 0 && (
        <p className="empty">
          {t.status === "open" || t.status === "draft"
            ? "Standings start when the first vault settles after the tournament opens."
            : "Nobody is ranked yet. Players need a scored vault, then they appear here."}
        </p>
      )}
      {ranked.length > 0 && (
        <>
          <StandingsTable rows={ranked.slice(0, 5)} caption="Top five players" />
          <p className="tn-more">
            <Link to={`/t/${t.id}/standings`}>All {plural(top.data?.total ?? ranked.length, "player")} →</Link>
          </p>
        </>
      )}
      {friends > 0 && (
        <p className="note">
          {plural(friends, "player")} you follow {friends === 1 ? "is" : "are"} in this tournament.
        </p>
      )}

      {t.prizeTotal !== "0" && splits.length > 0 && (
        <>
          <h3 className="sub-head">What the pot pays</h3>
          <dl className="receipt-list">
            {splits.map((s) => (
              <div key={s.place}>
                <dt>{ordinal(s.place)} place</dt>
                <dd className="num">{money(Number(s.amount))}</dd>
              </div>
            ))}
          </dl>
          <p className="fine">
            The prizes are held in an on-chain escrow.{" "}
            {t.chain ? `Escrow ${short(t.chain.address)}.` : "The escrow is created when the tournament opens."}
          </p>
        </>
      )}

      {mine.data && (
        <>
          <h3 className="sub-head">How you scored</h3>
          {mine.data.rounds.length === 0 ? (
            <p className="empty">None of your tickets has scored yet.</p>
          ) : (
            <dl className="receipt-list">
              {mine.data.rounds.map((r) => (
                <div key={r.round}>
                  <dt>
                    Vault <span className="mono">{short(r.round)}</span> · {r.correct} of 5 right{r.perfect ? " · perfect" : ""}
                  </dt>
                  <dd className="num">{plural(r.points, "point")}</dd>
                </div>
              ))}
              <div>
                <dt>Total</dt>
                <dd className="num">{plural(mine.data.points, "point")}</dd>
              </div>
            </dl>
          )}
        </>
      )}

      <div className="row-actions tn-foot">
        {room && (
          <Link className="btn btn-ghost btn-small" to={`/chat/${encodeURIComponent(room)}`}>
            Tournament chat
          </Link>
        )}
        {t.communityId && <ReportButton targetKind="community" targetId={t.communityId} />}
      </div>

      {sheet && <RegisterSheet t={t} you={you} onClose={() => setSheet(false)} />}
    </section>
  );
}
