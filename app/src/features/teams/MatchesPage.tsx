// /team/:slug/matches (list, propose, answer) and /team/:slug/matches/:id (the live score).
// A match is two teams playing the same vaults from a start time; the higher total of round scores wins.
import { canDo, type TeamMatchView, type TeamSummary } from "@safecrack/shared/teams";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Select,
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { useUi } from "../../state/ui";
import { answerMatch, friendly, getMatch, getTeam, isMissing, matches, proposeMatch, retryOnce } from "./api";
import { Crest } from "./Crest";
import { dateTimeText, ListSkeleton } from "./parts";

const STATUS: Record<TeamMatchView["status"], { label: string; tone: "neutral" | "ink" | "outline" | "hit" | "signal" | "danger" }> = {
  proposed: { label: "Waiting for an answer", tone: "outline" },
  accepted: { label: "Starts soon", tone: "ink" },
  live: { label: "Live", tone: "signal" },
  final: { label: "Final", tone: "hit" },
  declined: { label: "Declined", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

const points = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

function Side({ team, score }: { team: TeamSummary; score?: number }) {
  return (
    <Row gap={3} align="center">
      <Crest colour={team.colour} emblem={team.emblem} size="sm" />
      <Stack gap={1}>
        <b>
          {team.name} <span className="tm-tag">[{team.tag}]</span>
        </b>
        {score != null && <span className="num">{points(score)} points</span>}
      </Stack>
    </Row>
  );
}

function MatchCard({
  m,
  slug,
  mineId,
  captain,
  onAnswer,
  busy,
}: {
  m: TeamMatchView;
  slug: string;
  mineId: string;
  captain: boolean;
  onAnswer: (id: string, accept: boolean) => void;
  busy: boolean;
}) {
  const s = STATUS[m.status];
  const incoming = m.status === "proposed" && m.b.id === mineId && captain;
  const scored = m.status === "live" || m.status === "final";
  return (
    <Card to={incoming ? undefined : `/team/${slug}/matches/${m.id}`}>
      <Stack gap={3}>
        <Row gap={2} split align="center">
          <Badge tone={s.tone} dot={m.status === "live"}>
            {s.label}
          </Badge>
          <span className="fine">
            {m.rounds} vaults · {dateTimeText(m.startsAt)}
          </span>
        </Row>
        <div className="tm-versus">
          <Side team={m.a} score={scored ? m.aScore : undefined} />
          <span className="tm-vs">vs</span>
          <Side team={m.b} score={scored ? m.bScore : undefined} />
        </div>
        {incoming && (
          <Row gap={2}>
            <Button variant="primary" loading={busy} onClick={() => onAnswer(m.id, true)}>
              Accept
            </Button>
            <Button variant="quiet" loading={busy} onClick={() => onAnswer(m.id, false)}>
              Decline
            </Button>
            <LinkButton to={`/team/${slug}/matches/${m.id}`} variant="quiet">
              Details
            </LinkButton>
          </Row>
        )}
      </Stack>
    </Card>
  );
}

/** The next quarter hour at least an hour away, as the value of a datetime-local input. */
function defaultStart(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function MatchesPage() {
  const { slug = "" } = useParams();
  const qc = useQueryClient();
  const say = useUi((u) => u.say);
  const [proposing, setProposing] = useState(false);
  const [opponent, setOpponent] = useState("");
  const [rounds, setRounds] = useState<"5" | "10">("5");
  const [start, setStart] = useState(defaultStart);
  const [error, setError] = useState("");

  const page = useQuery({ queryKey: ["teams", "page", slug], queryFn: () => getTeam(slug), retry: retryOnce });
  const list = useQuery({ queryKey: ["teams", "matches", slug], queryFn: () => matches(slug), retry: retryOnce, refetchInterval: 30_000 });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["teams", "matches"] });
  const answer = useMutation({
    mutationFn: (v: { id: string; accept: boolean }) => answerMatch(slug, v.id, v.accept),
    onSuccess: (_r, v) => {
      say(v.accept ? "Match accepted" : "Match declined");
      refresh();
    },
    onError: (e) => say(friendly(e, "Couldn't answer. Try again."), "bad"),
  });
  const propose = useMutation({
    mutationFn: () => {
      const startsAt = Math.floor(new Date(start).getTime() / 1000);
      if (!Number.isFinite(startsAt)) throw new Error("Pick a start time.");
      return proposeMatch(slug, { opponent: opponent.trim().toLowerCase(), rounds: Number(rounds) as 5 | 10, startsAt });
    },
    onSuccess: () => {
      setProposing(false);
      setOpponent("");
      say("Challenge sent");
      refresh();
    },
    onError: (e) => setError(friendly(e, "Couldn't send the challenge. Check the team address and the start time.")),
  });

  if (page.isPending) return <MatchesSkeleton slug={slug} />;
  if (page.isError)
    return (
      <Page>
        <PageHeader title="Matches" back={{ to: "/teams", label: "Teams" }} />
        {isMissing(page.error) ? (
          <EmptyState icon="Alert" title="This team isn't open to you" action={<LinkButton to="/teams">Back to teams</LinkButton>}>
            It may be private or disbanded.
          </EmptyState>
        ) : (
          <ErrorState onRetry={() => void page.refetch()}>We couldn't load this team. Try again.</ErrorState>
        )}
      </Page>
    );
  const { team, viewerRole } = page.data;
  const captain = canDo(viewerRole, "match");
  const all = list.data?.matches ?? [];
  const open = all.filter((m) => ["proposed", "accepted", "live"].includes(m.status));
  const past = all.filter((m) => !["proposed", "accepted", "live"].includes(m.status));

  return (
    <Page width="wide">
      <PageHeader
        title="Matches"
        back={{ to: `/team/${slug}`, label: team.name }}
        description="Two teams play the same vaults. Each vault, a team scores the average of its best five members. The higher total wins."
        actions={
          captain && (
            <Button
              variant="primary"
              onClick={() => {
                setError("");
                setProposing(true);
              }}
            >
              Challenge a team
            </Button>
          )
        }
      />
      {list.isPending && <ListSkeleton rows={3} />}
      {list.isError &&
        (isMissing(list.error) ? (
          <EmptyState icon="Live" title="Matches are for team members">
            Join the team to see its matches.
          </EmptyState>
        ) : (
          <ErrorState onRetry={() => void list.refetch()}>We couldn't load the matches. Try again.</ErrorState>
        ))}
      {list.data && all.length === 0 && (
        <EmptyState
          icon="Live"
          title="No matches yet"
          action={
            captain && (
              <Button variant="primary" onClick={() => setProposing(true)}>
                Challenge a team
              </Button>
            )
          }
        >
          {captain ? "Challenge another captain to a 5 or 10 vault match." : "Your captain can challenge another team."}
        </EmptyState>
      )}
      <Stack gap={6}>
        {open.length > 0 && (
          <Section title="Coming up and live">
            <Stack gap={3}>
              {open.map((m) => (
                <MatchCard
                  key={m.id}
                  m={m}
                  slug={slug}
                  mineId={team.id}
                  captain={captain}
                  busy={answer.isPending}
                  onAnswer={(id, accept) => answer.mutate({ id, accept })}
                />
              ))}
            </Stack>
          </Section>
        )}
        {past.length > 0 && (
          <Section title="Finished">
            <Stack gap={3}>
              {past.map((m) => (
                <MatchCard key={m.id} m={m} slug={slug} mineId={team.id} captain={captain} busy={false} onAnswer={() => {}} />
              ))}
            </Stack>
          </Section>
        )}
      </Stack>

      <Sheet
        open={proposing}
        onClose={() => setProposing(false)}
        title="Challenge a team"
        description="The other team's captain gets the challenge and has 3 days to answer."
        footer={
          <>
            <Button variant="quiet" onClick={() => setProposing(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={propose.isPending}
              disabled={opponent.trim().length < 3}
              onClick={() => {
                setError("");
                propose.mutate();
              }}
            >
              Send challenge
            </Button>
          </>
        }
      >
        <Stack gap={4}>
          <Field label="Team address" hint="The last part of their page address, like red-foxes.">
            {(p) => <Input {...p} value={opponent} maxLength={32} autoCapitalize="none" onChange={(e) => setOpponent(e.target.value)} />}
          </Field>
          <Field label="Length">
            {(p) => (
              <Select {...p} value={rounds} onChange={(e) => setRounds(e.target.value as "5" | "10")}>
                <option value="5">5 vaults</option>
                <option value="10">10 vaults</option>
              </Select>
            )}
          </Field>
          <Field label="Start time" hint="Between 15 minutes and 7 days from now. Both teams play the vaults after this time.">
            {(p) => <Input {...p} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />}
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
        </Stack>
      </Sheet>
    </Page>
  );
}

function MatchesSkeleton({ slug }: { slug: string }) {
  return (
    <Page width="wide">
      <PageHeader title="Matches" back={{ to: `/team/${slug}`, label: "Team" }} />
      <ListSkeleton rows={3} />
    </Page>
  );
}

/** One match: the totals, who is ahead, and round by round. Refreshes while it is live. */
export function MatchPage() {
  const { slug = "", id = "" } = useParams();
  const q = useQuery({
    queryKey: ["teams", "match", slug, id],
    queryFn: () => getMatch(slug, id),
    retry: retryOnce,
    refetchInterval: (query) => (query.state.data?.match.status === "live" ? 15_000 : false),
  });
  const back = { to: `/team/${slug}/matches`, label: "Matches" };
  if (q.isPending)
    return (
      <Page width="wide">
        <PageHeader title="Match" back={back} />
        <SkeletonGroup label="Loading the match">
          <Skeleton h={120} block />
          <Skeleton h={200} block />
        </SkeletonGroup>
      </Page>
    );
  if (q.isError)
    return (
      <Page width="wide">
        <PageHeader title="Match" back={back} />
        {isMissing(q.error) ? (
          <EmptyState icon="Alert" title="This match isn't open to you" action={<LinkButton to={back.to}>Back to matches</LinkButton>}>
            Matches are for the two teams. Finished matches of public teams are open to everyone.
          </EmptyState>
        ) : (
          <ErrorState onRetry={() => void q.refetch()}>We couldn't load this match. Try again.</ErrorState>
        )}
      </Page>
    );
  const m = q.data.match;
  const s = STATUS[m.status];
  const total = m.aScore + m.bScore;
  const share = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 50);
  const scored = m.status === "live" || m.status === "final";
  return (
    <Page width="wide">
      <PageHeader
        title={`${m.a.name} vs ${m.b.name}`}
        back={back}
        badge={
          <Badge tone={s.tone} dot={m.status === "live"}>
            {s.label}
          </Badge>
        }
        description={`${m.rounds} vaults from ${dateTimeText(m.startsAt)}.`}
      />
      <Stack gap={5}>
        {m.status === "final" && (
          <Notice tone="hit" title={m.winner === "draw" ? "A draw" : `${m.winner === "a" ? m.a.name : m.b.name} won`}>
            Final score {points(m.aScore)} to {points(m.bScore)} after {m.rounds} vaults.
          </Notice>
        )}
        {(m.status === "declined" || m.status === "cancelled") && <Notice>This match won't be played.</Notice>}
        <Card tone="raised">
          <Stack gap={4}>
            <div className="tm-versus">
              <Side team={m.a} score={scored ? m.aScore : undefined} />
              <span className="tm-vs">vs</span>
              <Side team={m.b} score={scored ? m.bScore : undefined} />
            </div>
            {scored && (
              <Stack gap={2}>
                <span className="tm-bar" role="img" aria-label={`${m.a.name} has ${share(m.aScore)} percent of the points`}>
                  <span style={{ width: `${share(m.aScore)}%` }} />
                </span>
                <span className="fine">
                  {m.roundsDone} of {m.rounds} vaults counted
                </span>
              </Stack>
            )}
          </Stack>
        </Card>
        {scored && (
          <StatGrid>
            <Stat label={m.a.name} value={points(m.aScore)} hint="points" />
            <Stat label={m.b.name} value={points(m.bScore)} hint="points" />
            <Stat label="Vaults counted" value={`${m.roundsDone} of ${m.rounds}`} />
          </StatGrid>
        )}
        <Section title="Vault by vault">
          {m.perRound.length === 0 ? (
            <EmptyState compact icon="Live" title="No vaults counted yet">
              Scores appear here as each vault settles.
            </EmptyState>
          ) : (
            <ul className="tm-rounds" aria-label="Vault by vault">
              <li>
                <span className="label">Vault</span>
                <span className="label">{m.a.tag}</span>
                <span className="label">{m.b.tag}</span>
              </li>
              {m.perRound.map((r) => (
                <li key={r.n}>
                  <span>{r.n}</span>
                  <span className="num">{points(r.a)}</span>
                  <span className="num">{points(r.b)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </Stack>
    </Page>
  );
}
