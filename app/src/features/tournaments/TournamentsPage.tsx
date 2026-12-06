// /t: every tournament in three tabs (live, upcoming, past) and, when signed in, your own.
// Cards are the /modes shelf cards; "My tournaments" is the leaderboard table.
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { plural } from "../../lib/format";
import { useNow } from "../../state/clock";
import { Placeholder } from "../placeholders/Placeholder";
import { listTournaments, myTournaments, TournamentError, type TournamentView } from "./api";
import { type ListTab, LIST_TABS, prizeText, sortFor, tabOf, timeLines } from "./logic";
import { Gate, KindBadge, Loading, LoadError, StatusChip } from "./parts";

const EMPTY: Record<ListTab, string> = {
  live: "No tournament is running right now.",
  upcoming: "Nothing is open for sign-up yet. New daily and weekly tournaments appear a couple of days ahead.",
  past: "No finished tournaments yet.",
};
const accentOf = (t: TournamentView) => (t.status === "live" ? "signal" : t.status === "paid" ? "hit" : "brass");

export function TournamentCard({ t, now }: { t: TournamentView; now: number }) {
  return (
    <li className={`mode-card accent-${accentOf(t)}`}>
      <span className="tn-meta">
        <KindBadge kind={t.kind} />
        <StatusChip status={t.status} />
      </span>
      <h2>
        <Link to={`/t/${t.id}`}>{t.title}</Link>
      </h2>
      <span className="mode-when num">{timeLines(t, now)[0]}</span>
      <span className="mode-facts">
        <span>{plural(t.entrants, "player")}</span>
        <span>{t.prizeTotal === "0" ? prizeText(t.prizeTotal) : `Pot ${prizeText(t.prizeTotal)}`}</span>
      </span>
      <Link className="btn btn-ghost" to={`/t/${t.id}`}>
        {t.status === "open" || t.status === "live" ? "See and join" : "See the result"}
      </Link>
    </li>
  );
}

export function TournamentsPage() {
  return (
    <Gate>
      <Tournaments />
    </Gate>
  );
}

function Tournaments() {
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const list = useQuery({ queryKey: ["tournaments"], queryFn: listTournaments, refetchInterval: 30_000, retry: false });
  const mine = useQuery({ queryKey: ["tournaments", "mine"], queryFn: myTournaments, retry: false, staleTime: 30_000 });

  // The Worker answers 404 while its own tournaments switch is off.
  if (list.error instanceof TournamentError && list.error.status === 404) return <Placeholder title="Tournaments" what="Tournaments" />;

  const items = list.data?.items ?? [];
  const counts = { live: 0, upcoming: 0, past: 0 };
  for (const t of items) counts[tabOf(t.status)] += 1;
  const asked = params.get("tab");
  const first = LIST_TABS.find((x) => counts[x.id] > 0)?.id ?? "live";
  const tab: ListTab = LIST_TABS.some((x) => x.id === asked) ? (asked as ListTab) : first;
  const shown = sortFor(
    tab,
    items.filter((t) => tabOf(t.status) === tab),
  );

  return (
    <section className="page tn" aria-labelledby="tn-h">
      <header className="page-head">
        <h2 id="tn-h">Tournaments</h2>
        <p>
          Play the same vaults as always and your calls also score points over days or weeks. The top players split a pot, and anyone can
          check the maths.
        </p>
      </header>

      <div className="seg" role="radiogroup" aria-label="Tournaments">
        {LIST_TABS.map((x) => (
          <label key={x.id}>
            <input
              type="radio"
              name="tn-tab"
              value={x.id}
              checked={tab === x.id}
              onChange={() => setParams({ tab: x.id }, { replace: true })}
            />
            <span>
              {x.label}
              {list.data ? ` · ${counts[x.id]}` : ""}
            </span>
          </label>
        ))}
      </div>

      {list.isPending && (
        <>
          <Loading what="tournaments" />
          <ul className="modes-shelf" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <li key={i} className="sk tn-sk" />
            ))}
          </ul>
        </>
      )}
      {list.isError && <LoadError what="tournaments" error={list.error} retry={() => void list.refetch()} />}
      {list.data && shown.length === 0 && (
        <div className="lb-empty">
          <b>{LIST_TABS.find((x) => x.id === tab)?.label}: nothing here.</b>
          <p>{EMPTY[tab]}</p>
          <Link to="/" className="btn btn-ghost">
            Set five calls
          </Link>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="modes-shelf">
          {shown.map((t) => (
            <TournamentCard key={t.id} t={t} now={now} />
          ))}
        </ul>
      )}

      {mine.data && mine.data.length > 0 && (
        <>
          <h3 className="sub-head">My tournaments</h3>
          <table className="lb-table">
            <caption className="visually-hidden">Tournaments you have entered</caption>
            <thead>
              <tr>
                <th scope="col">Rank</th>
                <th scope="col">Tournament</th>
                <th scope="col">Points</th>
                <th scope="col">Prize</th>
              </tr>
            </thead>
            <tbody>
              {mine.data.map((m) => (
                <tr key={m.tournament.id}>
                  <td className="lb-rank num">{m.rank > 0 ? m.rank : "–"}</td>
                  <td className="lb-player">
                    <Link to={`/t/${m.tournament.id}`}>{m.tournament.title}</Link>
                  </td>
                  <td className="lb-score num">{m.points}</td>
                  <td className="tn-col num">{m.prize === "0" ? "No prize" : prizeText(m.prize)}</td>
                  <td className="tn-sub">{m.prize === "0" ? "No prize" : prizeText(m.prize)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {mine.isError && <p className="fine">Your tournaments can't load right now.</p>}
    </section>
  );
}
