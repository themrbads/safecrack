// /t/:tournament/standings: ranked players, 50 a page ("Load more"), your row pinned above the
// table when it is not on screen, and players who haven't scored enough vaults dimmed below.
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { plural } from "../../lib/format";
import { getStandings, getTournament, TournamentError } from "./api";
import { timeLines } from "./logic";
import { Back, Gate, LoadError, Loading, StatusChip } from "./parts";
import { StandingsTable } from "./Tables";
import { useNow } from "../../state/clock";
import { RankChip } from "../leaderboards/RankChip";

export function StandingsPage() {
  return (
    <Gate>
      <Standings />
    </Gate>
  );
}

function Standings() {
  const id = useParams().tournament ?? "";
  const now = useNow();
  const t = useQuery({ queryKey: ["tournament", id], queryFn: () => getTournament(id), retry: false, refetchInterval: 30_000 });
  const s = useInfiniteQuery({
    queryKey: ["tournament", id, "standings"],
    queryFn: ({ pageParam }) => getStandings(id, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    refetchInterval: 30_000,
    retry: false,
  });
  const tour = t.data?.tournament;
  const rows = s.data?.pages.flatMap((p) => p.rows) ?? [];
  const ranked = rows.filter((r) => r.qualified);
  const unranked = rows.filter((r) => !r.qualified);
  const me = s.data?.pages[0]?.me ?? null;
  const pinned = me && !rows.some((r) => r.you) ? me : null;
  const total = s.data?.pages[0]?.total ?? 0;
  const missing = s.error instanceof TournamentError && s.error.status === 404;

  return (
    <section className="page tn" aria-labelledby="tn-h">
      <Back to={`/t/${id}`}>{tour?.title ?? "Tournament"}</Back>
      <header className="page-head">
        <h2 id="tn-h">Standings</h2>
        <p>
          {tour ? (
            <>
              {timeLines(tour, now)[0]}. Points are 1 per call right plus a bonus for a perfect ticket, from your best ticket in each vault.
            </>
          ) : (
            "Points are 1 per call right plus a bonus for a perfect ticket, from your best ticket in each vault."
          )}
        </p>
        {tour && <StatusChip status={tour.status} />}
      </header>

      {s.isPending && <Loading what="standings" />}
      {missing && (
        <div className="lb-empty">
          <b>We can't find that tournament.</b>
          <p>The link may be wrong.</p>
          <Link to="/t" className="btn btn-ghost">
            See all tournaments
          </Link>
        </div>
      )}
      {s.isError && !missing && <LoadError what="the standings" error={s.error} retry={() => void s.refetch()} />}

      {pinned && (
        <section className="lb-me" aria-label="Your row">
          <span className="label">You</span>
          <RankChip rank={pinned.rank > 0 ? pinned.rank : null} period="" />
          <span className="num">{plural(pinned.points, "point")}</span>
          <span className="fine">
            {plural(pinned.rounds, "vault")} · {pinned.perfect} perfect
          </span>
        </section>
      )}

      {s.data && rows.length === 0 && !pinned && (
        <div className="lb-empty">
          <b>Nobody is on the table yet.</b>
          <p>
            Standings start when the first vault settles after the tournament opens. Every ticket you play in a vault that locks after you
            join counts.
          </p>
          <Link to={`/t/${id}`} className="btn btn-ghost">
            Back to the tournament
          </Link>
        </div>
      )}

      {ranked.length > 0 && <StandingsTable rows={ranked} caption="Ranked players" />}

      {unranked.length > 0 && (
        <>
          <h3 className="sub-head">Not ranked yet</h3>
          <p className="fine">
            These players joined but have not scored in {plural(tour?.rules.minRounds ?? 1, "vault")} yet, so they have no rank and can't be
            paid.
          </p>
          <StandingsTable rows={unranked} caption="Players who are not ranked yet" dim />
        </>
      )}

      {s.hasNextPage && (
        <div className="row-actions tn-more">
          <button type="button" className="btn btn-ghost" disabled={s.isFetchingNextPage} onClick={() => void s.fetchNextPage()}>
            {s.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
      {s.data && total > 0 && (
        <p className="fine lb-totals">
          {plural(total, "player")} entered. Players who hide from the boards still rank, shown as "Hidden player".
        </p>
      )}
    </section>
  );
}
