// /team/:slug: stats, roster, history and (for members) the team board and chat. Behind the `teams` flag.
import { canDo, type TeamHistoryItem, type TeamMemberView, type TeamPage as TeamData } from "@safecrack/shared/teams";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams, useSearchParams } from "react-router";
import {
  Avatar,
  Badge,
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
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
  TabPanel,
  Tabs,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { useFlag } from "../../lib/flags";
import { useUi } from "../../state/ui";
import { fetchBoard } from "../leaderboards/api";
import { ReportButton } from "../safety/ReportButton";
import { friendly, getTeam, isMissing, joinTeam, leaveTeam, mine, retryOnce } from "./api";
import { Crest } from "./Crest";
import { accuracyText, dateText, ListSkeleton, playerName, rankText, roleLabel, useSignedIn } from "./parts";

type View = "roster" | "history" | "board";

function MemberCard({ m }: { m: TeamMemberView }) {
  const name = playerName(m.card);
  const row = (
    <Row gap={3} align="center">
      <Avatar name={name} src={null} />
      <Stack gap={1}>
        <b>{name}</b>
        <span className="fine">Joined {dateText(m.joinedAt)}</span>
      </Stack>
      <Badge tone={m.role === "captain" ? "ink" : "outline"}>{roleLabel(m.role)}</Badge>
    </Row>
  );
  // A private profile has no page to open; the name still shows.
  return m.card.href && !m.card.private ? <Card to={m.card.href}>{row}</Card> : <Card>{row}</Card>;
}

function History({ items }: { items: TeamHistoryItem[] }) {
  if (items.length === 0)
    return (
      <EmptyState icon="Live" title="Nothing here yet">
        Matches, milestones and badges appear here as the team plays.
      </EmptyState>
    );
  return (
    <List label="Team history">
      {items.map((h) => (
        <ListRow
          key={h.id}
          title={h.text}
          meta={dateText(h.at)}
          trailing={h.kind === "badge" ? <Badge tone="hit">Badge</Badge> : undefined}
        />
      ))}
    </List>
  );
}

/** The in-team ranking: the board for scope team:<id>. Rows show names only, never an address. */
function MemberBoard({ teamId }: { teamId: string }) {
  const q = useQuery({
    queryKey: ["teams", "member-board", teamId],
    queryFn: () => fetchBoard(`team:${teamId}`, "all", "accuracy"),
    retry: retryOnce,
    staleTime: 60_000,
  });
  if (q.isPending) return <ListSkeleton rows={4} />;
  if (q.isError) return <ErrorState onRetry={() => void q.refetch()}>We couldn't load the team board. Try again.</ErrorState>;
  if (q.data.items.length === 0)
    return (
      <EmptyState icon="Live" title="No ranked members yet">
        Members appear here after 20 settled calls.
      </EmptyState>
    );
  return (
    <List label="Team members by accuracy">
      {q.data.items.map((r) => (
        <ListRow
          key={r.rank}
          leading={<Badge tone="ink">#{r.rank}</Badge>}
          title={r.displayName || (r.handle ? `@${r.handle}` : "Hidden player")}
          meta={`${r.correct} of ${r.calls} calls right`}
          trailing={<span className="num">{accuracyText(r.accuracy)}</span>}
          to={r.href ?? undefined}
        />
      ))}
    </List>
  );
}

export function TeamPage() {
  const { slug = "" } = useParams();
  const [search] = useSearchParams();
  const code = search.get("code") ?? "";
  const [view, setView] = useState<View>("roster");
  const [leaving, setLeaving] = useState(false);
  const qc = useQueryClient();
  const say = useUi((u) => u.say);
  const chatOn = useFlag("chat");
  const { signedIn } = useSignedIn();

  const q = useQuery({ queryKey: ["teams", "page", slug], queryFn: () => getTeam(slug), retry: retryOnce });
  const own = useQuery({ queryKey: ["teams", "mine"], queryFn: mine, retry: retryOnce, enabled: signedIn, staleTime: 15_000 });

  const done = () => void qc.invalidateQueries({ queryKey: ["teams"] });
  const join = useMutation({
    mutationFn: () => joinTeam(slug, code || undefined),
    onSuccess: () => {
      say("You joined the team");
      done();
    },
    onError: (e) => say(friendly(e, "Couldn't join. The link may have expired. Ask the captain for a new one."), "bad"),
  });
  const leave = useMutation({
    mutationFn: () => leaveTeam(slug),
    onSuccess: () => {
      setLeaving(false);
      say("You left the team");
      done();
    },
    onError: (e) => say(friendly(e, "Couldn't leave. Try again."), "bad"),
  });

  if (q.isPending)
    return (
      <Page width="wide">
        <PageHeader title="Team" back={{ to: "/teams", label: "Teams" }} />
        <SkeletonGroup label="Loading the team">
          <Skeleton h={88} block />
          <Skeleton h={120} block />
          <Skeleton h={240} block />
        </SkeletonGroup>
      </Page>
    );
  if (q.isError) {
    if (isMissing(q.error)) return <Unavailable />;
    return (
      <Page width="wide">
        <PageHeader title="Team" back={{ to: "/teams", label: "Teams" }} />
        <ErrorState onRetry={() => void q.refetch()}>We couldn't load this team. Try again.</ErrorState>
      </Page>
    );
  }

  const data: TeamData = q.data;
  const { team, viewerRole, stats } = data;
  const member = viewerRole !== null;
  const pending = own.data?.invites.some((i) => i.team.id === team.id) ?? false;
  const canJoin = !member && signedIn && (!!code || pending);
  const showRoster = data.members.length > 0;

  return (
    <Page width="wide">
      <PageHeader
        title={team.name}
        back={{ to: "/teams", label: "Teams" }}
        badge={
          team.status === "held" ? (
            <Badge tone="signal">Under review</Badge>
          ) : team.visibility === "private" ? (
            <Badge tone="outline">Private</Badge>
          ) : undefined
        }
        description={team.bio || `${plural(team.memberCount, "member")} · ${rankText(team.rank)}`}
        actions={
          <Row gap={2}>
            <Crest colour={team.colour} emblem={team.emblem} size="lg" />
          </Row>
        }
      />
      <Stack gap={5}>
        <Row gap={2}>
          {canJoin && (
            <Button variant="primary" loading={join.isPending} onClick={() => join.mutate()}>
              Join team
            </Button>
          )}
          {member && canDo(viewerRole, "invite") && (
            <LinkButton to={`/team/${team.slug}/manage`} variant="secondary">
              Manage team
            </LinkButton>
          )}
          {member && (
            <LinkButton to={`/team/${team.slug}/matches`} variant="secondary">
              Matches
            </LinkButton>
          )}
          {member && chatOn && (
            <LinkButton to={`/chat/${encodeURIComponent(`team:${team.id}`)}`} variant="secondary">
              Team chat
            </LinkButton>
          )}
          {viewerRole && viewerRole !== "captain" && (
            <Button variant="quiet" onClick={() => setLeaving(true)}>
              Leave team
            </Button>
          )}
          <ReportButton targetKind="team" targetId={team.id} />
        </Row>

        {!member && !canJoin && (
          <Notice>Teams are by invitation. Ask the captain for an invite link, or look in Teams for an invite waiting for you.</Notice>
        )}
        {!member && !signedIn && code && <Notice tone="signal">Sign in to join this team with your invite link.</Notice>}
        {viewerRole === "captain" && (
          <Notice>You lead this team. To leave, hand it to another member or disband it from Manage team.</Notice>
        )}

        <StatGrid>
          <Stat
            label="Accuracy this week"
            value={accuracyText(stats.week.accuracy)}
            hint={`${plural(stats.week.rounds, "vault")} played together`}
          />
          <Stat
            label="Accuracy all time"
            value={accuracyText(stats.all.accuracy)}
            hint={`${plural(stats.all.rounds, "vault")} played together`}
          />
          <Stat label="Rank" value={rankText(team.rank)} hint={stats.all.ranked ? "By careful accuracy" : "Needs 3 members and 5 vaults"} />
          <Stat label="Members" value={team.memberCount} hint="Up to 25" />
        </StatGrid>

        <Tabs
          idBase="tm-page"
          label="Team"
          value={view}
          onChange={(v) => setView(v as View)}
          items={[
            { id: "roster", label: "Roster", count: data.members.length || undefined },
            { id: "history", label: "History" },
            ...(member ? [{ id: "board", label: "Member ranking" }] : []),
          ]}
        />
        <TabPanel idBase="tm-page" id="roster" value={view}>
          {showRoster ? (
            <Grid min={280}>
              {data.members.map((m) => (
                <MemberCard key={m.ref} m={m} />
              ))}
            </Grid>
          ) : (
            <EmptyState icon="Live" title="The roster is private">
              Only members can see who is on this team.
            </EmptyState>
          )}
        </TabPanel>
        <TabPanel idBase="tm-page" id="history" value={view}>
          <History items={data.history} />
        </TabPanel>
        {member && (
          <TabPanel idBase="tm-page" id="board" value={view}>
            <MemberBoard teamId={team.id} />
          </TabPanel>
        )}
      </Stack>

      <Sheet
        open={leaving}
        onClose={() => setLeaving(false)}
        title={`Leave ${team.name}?`}
        description="You'll lose access to the team chat. Your past tickets and stats stay yours. A captain can invite you again after a day."
        footer={
          <>
            <Button variant="quiet" onClick={() => setLeaving(false)}>
              Stay on the team
            </Button>
            <Button variant="danger" loading={leave.isPending} onClick={() => leave.mutate()}>
              Leave team
            </Button>
          </>
        }
      />
    </Page>
  );
}

/** A private team, a held one or one that is gone all look the same to an outsider. */
function Unavailable() {
  return (
    <Page width="narrow">
      <PageHeader title="Team" back={{ to: "/teams", label: "Teams" }} />
      <EmptyState
        icon="Alert"
        title="This team isn't open to you"
        action={
          <LinkButton to="/teams" variant="primary">
            Find another team
          </LinkButton>
        }
      >
        It may be private, still under review, or disbanded. If a captain invited you, open the invite link they sent.
      </EmptyState>
    </Page>
  );
}
