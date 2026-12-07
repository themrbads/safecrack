// /teams: find a team, see the ranking, and your own teams and invites. Behind the `teams` flag.
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { TeamsMine } from "@safecrack/shared/teams";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Grid,
  Input,
  LinkButton,
  List,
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
import { useUi } from "../../state/ui";
import { type BoardWindow, directory, friendly, isMissing, joinTeam, leaderboard, mine, retryOnce } from "./api";
import { Crest } from "./Crest";
import { accuracyText, ListSkeleton, rankText, roleLabel, TeamListRow, TeamsOff, useSignedIn } from "./parts";

type View = "teams" | "ranking" | "yours";

export function DirectoryPage() {
  const [view, setView] = useState<View>("teams");
  const [win, setWin] = useState<BoardWindow>("7d");
  const [q, setQ] = useState("");
  const { signedIn } = useSignedIn();
  const search = q.trim().length >= 2 ? q.trim() : "";

  const list = useQuery({ queryKey: ["teams", "dir", search], queryFn: () => directory(search), retry: retryOnce, staleTime: 30_000 });
  const board = useQuery({
    queryKey: ["teams", "board", win],
    queryFn: () => leaderboard(win),
    retry: retryOnce,
    enabled: view === "ranking",
    staleTime: 30_000,
  });
  const own = useQuery({ queryKey: ["teams", "mine"], queryFn: mine, retry: retryOnce, enabled: signedIn, staleTime: 15_000 });

  if ([list, board, own].some((x) => isMissing(x.error)) && !list.data) return <TeamsOff />;

  const invites = own.data?.invites.length ?? 0;
  return (
    <Page width="wide">
      <PageHeader
        title="Teams"
        description="Play the vault together. A team's score each round is the average of its best five members, so a bigger team has no edge."
        actions={
          <LinkButton to="/teams/new" variant="primary">
            Start a team
          </LinkButton>
        }
      />
      <Tabs
        idBase="tm-dir"
        label="Teams"
        value={view}
        onChange={(v) => setView(v as View)}
        items={[
          { id: "teams", label: "Find a team" },
          { id: "ranking", label: "Ranking" },
          ...(signedIn ? [{ id: "yours", label: "Yours", count: invites || undefined }] : []),
        ]}
      />

      <TabPanel idBase="tm-dir" id="teams" value={view}>
        <Stack gap={4}>
          <Field label="Search teams" hint="Type at least two letters of the name.">
            {(p) => <Input {...p} type="search" value={q} maxLength={32} onChange={(e) => setQ(e.target.value)} />}
          </Field>
          {list.isPending && <ListSkeleton />}
          {list.isError && <ErrorState onRetry={() => void list.refetch()}>We couldn't load the teams. Try again.</ErrorState>}
          {list.data && list.data.teams.length === 0 && (
            <EmptyState
              icon="Live"
              title={search ? "No team matches that" : "No teams yet"}
              action={
                !search && (
                  <LinkButton to="/teams/new" variant="primary">
                    Start the first team
                  </LinkButton>
                )
              }
            >
              {search ? "Check the spelling, or start a team with that name." : "Teams appear here as soon as someone starts one."}
            </EmptyState>
          )}
          {list.data && list.data.teams.length > 0 && (
            <Grid min={300}>
              {list.data.teams.map((t) => (
                <Card key={t.id} to={`/team/${t.slug}`}>
                  <Row gap={3} align="center">
                    <Crest colour={t.colour} emblem={t.emblem} />
                    <Stack gap={1}>
                      <b>
                        {t.name} <span className="tm-tag">[{t.tag}]</span>
                      </b>
                      <span className="fine">
                        {plural(t.memberCount, "member")} · {rankText(t.rank)}
                      </span>
                    </Stack>
                  </Row>
                </Card>
              ))}
            </Grid>
          )}
        </Stack>
      </TabPanel>

      <TabPanel idBase="tm-dir" id="ranking" value={view}>
        <Stack gap={4}>
          <Tabs
            idBase="tm-win"
            label="Period"
            value={win}
            onChange={(v) => setWin(v as BoardWindow)}
            items={[
              { id: "7d", label: "This week" },
              { id: "all", label: "All time" },
            ]}
          />
          <p className="fine">
            Teams are ranked once three members have played five vaults together. We sort by a careful accuracy, so a few lucky calls can't
            top the list.
          </p>
          {board.isPending && <ListSkeleton />}
          {board.isError && <ErrorState onRetry={() => void board.refetch()}>We couldn't load the ranking. Try again.</ErrorState>}
          {board.data && board.data.rows.length === 0 && (
            <EmptyState icon="Live" title="No ranked teams yet">
              A team needs three members and five vaults played together to appear here.
            </EmptyState>
          )}
          {board.data && board.data.rows.length > 0 && (
            <List label="Team ranking">
              {board.data.rows.map((r) => (
                <TeamListRow
                  key={r.team.id}
                  team={r.team}
                  meta={`${plural(r.stats.rounds, "vault")} played together`}
                  trailing={
                    <Row gap={3} align="center">
                      <span className="num">{accuracyText(r.stats.accuracy)}</span>
                      <Badge tone="ink">{rankText(r.team.rank)}</Badge>
                    </Row>
                  }
                />
              ))}
            </List>
          )}
        </Stack>
      </TabPanel>

      <TabPanel idBase="tm-dir" id="yours" value={view}>
        <Yours own={own} />
      </TabPanel>
    </Page>
  );
}

function Yours({ own }: { own: UseQueryResult<TeamsMine, unknown> }) {
  const qc = useQueryClient();
  const say = useUi((u) => u.say);
  const accept = useMutation({
    mutationFn: (slug: string) => joinTeam(slug),
    onSuccess: () => {
      say("You joined the team");
      void qc.invalidateQueries({ queryKey: ["teams"] });
    },
    onError: (e) => say(friendly(e, "Couldn't join. Try again."), "bad"),
  });
  if (own.isPending) return <ListSkeleton rows={3} />;
  if (own.isError) return <ErrorState onRetry={() => void own.refetch()}>We couldn't load your teams. Try again.</ErrorState>;
  const { teams, invites } = own.data;
  return (
    <Stack gap={5}>
      {invites.length > 0 && (
        <Section title="Invites" level={2}>
          <List label="Invites">
            {invites.map((i) => (
              <TeamListRow
                key={i.id}
                team={i.team}
                trailing={
                  <Button size="sm" variant="primary" loading={accept.isPending} onClick={() => accept.mutate(i.team.slug)}>
                    Join
                  </Button>
                }
                to={`/team/${i.team.slug}`}
              />
            ))}
          </List>
        </Section>
      )}
      <Section title="Your teams" level={2}>
        {teams.length === 0 ? (
          <EmptyState
            icon="Live"
            title="You're not on a team yet"
            action={
              <LinkButton to="/teams/new" variant="primary">
                Start a team
              </LinkButton>
            }
          >
            Start one, or ask a captain for an invite link. You can be on up to three teams.
          </EmptyState>
        ) : (
          <List label="Your teams">
            {teams.map((t) => (
              <TeamListRow key={t.team.id} team={t.team} trailing={<Badge tone="outline">{roleLabel(t.role)}</Badge>} />
            ))}
          </List>
        )}
      </Section>
      {invites.length === 0 && teams.length > 0 && <Notice>New invites will show up here and in your alerts.</Notice>}
    </Stack>
  );
}
