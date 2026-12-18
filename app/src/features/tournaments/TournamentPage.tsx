// /t/:tournament: the public page of one tournament. Works signed out; signing up, "how you
// scored" and the friends hint need the session. Countdowns tick on the app clock.
import { roomIdFor } from "@safecrack/shared/chat";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { money, plural, short } from "../../lib/format";
import { useNow } from "../../state/clock";
import { ReportButton } from "../safety/ReportButton";
import { getMyScoring, getStandings, getTournament, TournamentError, type TournamentDetail } from "./api";
import { StandingsList } from "./Lists";
import { entryWords, ordinal, prizeSplit, prizeText, rulesWords, timeLines, when } from "./logic";
import { Gate, KindBadge, ListSkeleton, PageLoading, StatusBadge } from "./parts";
import { Checks, RegisterSheet } from "./RegisterSheet";

const BACK = { to: "/t", label: "All tournaments" };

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

  if (q.isPending) return <PageLoading back={BACK} title="Tournament" />;
  if (q.error instanceof TournamentError && q.error.status === 404)
    return (
      <Page width="narrow">
        <PageHeader title="Tournament" back={BACK} />
        <EmptyState
          icon="Trophy"
          title="We can't find that tournament"
          action={
            <LinkButton to="/t" variant="secondary">
              See all tournaments
            </LinkButton>
          }
        >
          It may have ended a while ago, or the link is wrong.
        </EmptyState>
      </Page>
    );
  if (q.isError)
    return (
      <Page width="narrow">
        <PageHeader title="Tournament" back={BACK} />
        <ErrorState title="Couldn't load this tournament" onRetry={() => void q.refetch()} />
      </Page>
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
    <Page width="wide">
      <PageHeader
        back={BACK}
        title={t.title}
        description={t.description || undefined}
        badge={
          <>
            <KindBadge kind={t.kind} /> <StatusBadge status={t.status} />
          </>
        }
        actions={
          t.status === "cancelled" ? undefined : (
            <>
              {you.registered ? (
                <Badge tone="hit">You're in</Badge>
              ) : (
                canJoin && (
                  <Button variant="primary" onClick={() => setSheet(true)}>
                    Register
                  </Button>
                )
              )}
              <LinkButton to={`/t/${t.id}/standings`}>Standings</LinkButton>
              {t.prizeTotal !== "0" && <LinkButton to={`/t/${t.id}/prizes`}>Prizes</LinkButton>}
            </>
          )
        }
      />

      {t.status === "cancelled" && <Notice>This tournament was cancelled. Nobody is charged, and no prizes are paid.</Notice>}

      <div className="tn-layout">
        <Stack gap={6}>
          {!you.registered && canJoin && you.checks.length > 0 && (
            <Section title="Can you join?">
              <Checks checks={you.checks} />
            </Section>
          )}

          <Section title="How scoring works">
            <ul className="tn-rules">
              {rulesWords(t.rules).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </Section>

          {announcements.length > 0 && (
            <Section title="Announcements">
              <List label="Announcements">
                {announcements.map((a) => (
                  <ListRow key={a.id} title={a.text} meta={when(a.createdAt)} />
                ))}
              </List>
            </Section>
          )}

          <Section
            title="Top of the table"
            actions={
              ranked.length > 0 && (
                <LinkButton to={`/t/${t.id}/standings`} variant="quiet" size="sm">
                  All {plural(top.data?.total ?? ranked.length, "player")}
                </LinkButton>
              )
            }
          >
            {top.isPending && <ListSkeleton rows={3} />}
            {top.isError && <ErrorState title="Couldn't load the standings" onRetry={() => void top.refetch()} />}
            {top.data && ranked.length === 0 && (
              <EmptyState icon="Trophy" title="Nobody is ranked yet" compact>
                {t.status === "open" || t.status === "draft"
                  ? "Standings start when the first vault settles after the tournament opens."
                  : "Players need a scored vault, then they appear here."}
              </EmptyState>
            )}
            {ranked.length > 0 && <StandingsList rows={ranked.slice(0, 5)} label="Top five players" />}
            {friends > 0 && (
              <Notice>
                {plural(friends, "player")} you follow {friends === 1 ? "is" : "are"} in this tournament.
              </Notice>
            )}
          </Section>

          {mine.data && (
            <Section title="How you scored">
              {mine.data.rounds.length === 0 ? (
                <EmptyState title="None of your tickets has scored yet" compact>
                  Your best ticket in each vault shows here once the vault settles.
                </EmptyState>
              ) : (
                <List label="Your best ticket in each vault">
                  {mine.data.rounds.map((r) => (
                    <ListRow
                      key={r.round}
                      title={
                        <>
                          Vault <span className="mono">{short(r.round)}</span>
                        </>
                      }
                      meta={`${r.correct} of 5 right${r.perfect ? " · perfect" : ""}`}
                      trailing={<span className="num">{plural(r.points, "point")}</span>}
                    />
                  ))}
                  <ListRow title="Total" trailing={<span className="num">{plural(mine.data.points, "point")}</span>} />
                </List>
              )}
            </Section>
          )}
        </Stack>

        <Stack gap={5} className="tn-aside">
          <StatGrid>
            <Stat label="Time" value={lines[0]} hint={lines[1]} tone={t.status === "live" ? "signal" : undefined} />
            <Stat
              label="Prize"
              value={t.prizeTotal === "0" ? "Points only" : prizeText(t.prizeTotal)}
              hint={t.prizeTotal === "0" ? "No cash prize" : "Pot"}
            />
            <Stat label="Players" value={t.maxEntrants ? `${t.entrants} of ${t.maxEntrants}` : t.entrants} />
          </StatGrid>
          <List label="Dates and entry">
            <ListRow title="Starts" trailing={<span className="num">{when(t.startsAt)}</span>} />
            <ListRow title="Ends" trailing={<span className="num">{when(t.endsAt)}</span>} />
            <ListRow title="Sign-up closes" trailing={<span className="num">{when(t.registerUntil)}</span>} />
            <ListRow title="Who can join" meta={entryWords(t.entry).join(" · ")} />
          </List>

          {t.prizeTotal !== "0" && splits.length > 0 && (
            <Section title="What the pot pays" level={3}>
              <List label="Prize split">
                {splits.map((s) => (
                  <ListRow
                    key={s.place}
                    title={`${ordinal(s.place)} place`}
                    trailing={<span className="num">{money(Number(s.amount))}</span>}
                  />
                ))}
              </List>
              <p className="tn-fine">
                The prizes are held in an on-chain escrow.{" "}
                {t.chain ? `Escrow ${short(t.chain.address)}.` : "The escrow is created when the tournament opens."}
              </p>
            </Section>
          )}

          <Row gap={3}>
            {room && (
              <LinkButton to={`/chat/${encodeURIComponent(room)}`} variant="quiet" size="sm">
                Tournament chat
              </LinkButton>
            )}
            {t.communityId && <ReportButton targetKind="community" targetId={t.communityId} />}
          </Row>
        </Stack>
      </div>

      {sheet && <RegisterSheet t={t} you={you} onClose={() => setSheet(false)} />}
    </Page>
  );
}
