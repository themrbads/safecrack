// /t/:tournament/standings: ranked players, 50 a page ("Load more"), your row pinned above the
// list when it is not on screen, and players who haven't scored enough vaults listed below.
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Stack,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { useNow } from "../../state/clock";
import { getStandings, getTournament, TournamentError } from "./api";
import { StandingsList } from "./Lists";
import { timeLines } from "./logic";
import { Gate, ListSkeleton, StatusBadge } from "./parts";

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
  const rule = "Points are 1 per call right plus a bonus for a perfect ticket, from your best ticket in each vault.";

  return (
    <Page width="wide">
      <PageHeader
        back={{ to: `/t/${id}`, label: tour?.title ?? "Tournament" }}
        title="Standings"
        description={tour ? `${timeLines(tour, now)[0]}. ${rule}` : rule}
        badge={tour && <StatusBadge status={tour.status} />}
      />
      <Stack gap={6}>
        {s.isPending && <ListSkeleton rows={8} />}
        {missing && (
          <EmptyState
            icon="Trophy"
            title="We can't find that tournament"
            action={
              <LinkButton to="/t" variant="secondary">
                See all tournaments
              </LinkButton>
            }
          >
            The link may be wrong.
          </EmptyState>
        )}
        {s.isError && !missing && <ErrorState title="Couldn't load the standings" onRetry={() => void s.refetch()} />}

        {pinned && (
          <Card tone="sunken" title="Your row">
            <Row gap={3} align="center">
              <Badge tone="ink">{pinned.rank > 0 ? `#${pinned.rank}` : "Unranked"}</Badge>
              <span className="num">{plural(pinned.points, "point")}</span>
              <span className="tn-fine">
                {plural(pinned.rounds, "vault")} · {pinned.perfect} perfect
              </span>
            </Row>
          </Card>
        )}

        {s.data && rows.length === 0 && !pinned && (
          <EmptyState
            icon="Trophy"
            title="Nobody is on the table yet"
            action={
              <LinkButton to={`/t/${id}`} variant="secondary">
                Back to the tournament
              </LinkButton>
            }
          >
            Standings start when the first vault settles after the tournament opens. Every ticket you play in a vault that locks after you
            join counts.
          </EmptyState>
        )}

        {ranked.length > 0 && (
          <Section title="Ranked players">
            <StandingsList rows={ranked} label="Ranked players" />
          </Section>
        )}

        {unranked.length > 0 && (
          <Section
            title="Not ranked yet"
            description={`These players joined but have not scored in ${plural(tour?.rules.minRounds ?? 1, "vault")} yet, so they have no rank and can't be paid.`}
          >
            <StandingsList rows={unranked} label="Players who are not ranked yet" />
          </Section>
        )}

        {s.hasNextPage && (
          <Row gap={3}>
            <Button loading={s.isFetchingNextPage} onClick={() => void s.fetchNextPage()}>
              Load more
            </Button>
          </Row>
        )}
        {s.data && total > 0 && (
          <Notice>
            <Badge tone="outline">{plural(total, "player")}</Badge> entered. Players who hide from the boards still rank, shown as "Hidden
            player".
          </Notice>
        )}
      </Stack>
    </Page>
  );
}
