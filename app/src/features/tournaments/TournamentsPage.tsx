// /t: every tournament in three tabs (live, upcoming, past) and, when signed in, your own.
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Grid,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Stack,
  TabPanel,
  Tabs,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { useNow } from "../../state/clock";
import { Placeholder } from "../placeholders/Placeholder";
import { listTournaments, myTournaments, TournamentError, type TournamentView } from "./api";
import { type ListTab, LIST_TABS, prizeText, sortFor, tabOf, timeLines } from "./logic";
import { CardsSkeleton, Gate, KindBadge, StatusBadge } from "./parts";

const EMPTY: Record<ListTab, string> = {
  live: "No tournament is running right now.",
  upcoming: "Nothing is open for sign-up yet. New daily and weekly tournaments appear a couple of days ahead.",
  past: "No finished tournaments yet.",
};
const HEADING: Record<ListTab, string> = { live: "Running now", upcoming: "Open for sign-up", past: "Finished" };

export function TournamentCard({ t, now }: { t: TournamentView; now: number }) {
  return (
    <Card to={`/t/${t.id}`} title={t.title}>
      <Stack gap={3}>
        <Row gap={2}>
          <KindBadge kind={t.kind} />
          <StatusBadge status={t.status} />
        </Row>
        <span className="num">{timeLines(t, now)[0]}</span>
        <Row gap={4} split>
          <span>{plural(t.entrants, "player")}</span>
          <span>{t.prizeTotal === "0" ? prizeText(t.prizeTotal) : `Pot ${prizeText(t.prizeTotal)}`}</span>
        </Row>
        <span className="tn-cta">{t.status === "open" || t.status === "live" ? "See and join" : "See the result"}</span>
      </Stack>
    </Card>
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
    <Page width="wide">
      <PageHeader
        title="Tournaments"
        description="Play the same vaults as always and your calls also score points over days or weeks. The top players split a pot, and anyone can check the maths."
      />
      <Stack gap={6}>
        <Stack gap={4}>
          <Tabs
            label="Tournaments"
            idBase="tn-list"
            value={tab}
            onChange={(id) => setParams({ tab: id }, { replace: true })}
            items={LIST_TABS.map((x) => ({ id: x.id, label: x.label, count: list.data ? counts[x.id] : undefined }))}
          />
          <TabPanel idBase="tn-list" id={tab} value={tab}>
            <Section title={HEADING[tab]}>
              {list.isPending && <CardsSkeleton />}
              {list.isError && <ErrorState title="Couldn't load tournaments" onRetry={() => void list.refetch()} />}
              {list.data && shown.length === 0 && (
                <EmptyState
                  icon="Trophy"
                  title={`Nothing ${tab === "live" ? "running" : tab === "upcoming" ? "open" : "finished"} yet`}
                  action={
                    <LinkButton to="/" variant="secondary">
                      Set five calls
                    </LinkButton>
                  }
                >
                  {EMPTY[tab]}
                </EmptyState>
              )}
              {shown.length > 0 && (
                <Grid min={300}>
                  {shown.map((t) => (
                    <TournamentCard key={t.id} t={t} now={now} />
                  ))}
                </Grid>
              )}
            </Section>
          </TabPanel>
        </Stack>

        {mine.data && mine.data.length > 0 && (
          <Section title="My tournaments" description="Tournaments you have entered.">
            <List label="Tournaments you have entered">
              {mine.data.map((m) => (
                <ListRow
                  key={m.tournament.id}
                  to={`/t/${m.tournament.id}`}
                  leading={<span className="tn-rank num">{m.rank > 0 ? m.rank : "–"}</span>}
                  title={m.tournament.title}
                  meta={`${plural(m.points, "point")} · ${m.prize === "0" ? "No prize" : prizeText(m.prize)}`}
                  trailing={<StatusBadge status={m.tournament.status} />}
                />
              ))}
            </List>
          </Section>
        )}
        {mine.isError && (
          <Notice
            action={
              <Button variant="quiet" size="sm" onClick={() => void mine.refetch()}>
                Try again
              </Button>
            }
          >
            Your tournaments can't load right now.
          </Notice>
        )}
      </Stack>
    </Page>
  );
}
