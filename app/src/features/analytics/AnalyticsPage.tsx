// /admin/analytics (workstream: analytics-data). Aggregates from the rollup tables only: no wallet,
// handle or post is ever shown. The server answers 404 to non-admins, which reads "Not available".
// Behind the `analytics_admin` flag (and FEATURE_ANALYTICS on the Worker).

import type { AnalyticsAiPanel } from "@safecrack/shared";
import { type UseQueryResult, keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import {
  Badge,
  Card,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Grid,
  Meter,
  Notice,
  Page,
  PageHeader,
  Section,
  Select,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
  TabPanel,
  Tabs,
} from "../../components/ui";
import { type Range, NotAvailable, RANGES, getAi, getCrowd, getEngagement, getFunnel, getPlayers, getRetention } from "./api";
import { agoText, dayLabel, num, retained, share } from "./format";

const TABS = [
  { id: "players", label: "Players" },
  { id: "retention", label: "Retention" },
  { id: "crowd", label: "Crowd" },
  { id: "engagement", label: "Communities" },
  { id: "ai", label: "AI health" },
];

/** Loading, error and not-available states around one panel; `children` runs only with data. */
function Async<T>({ q, children }: { q: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (q.isPending)
    return (
      <SkeletonGroup>
        <Grid min={200}>
          <Skeleton h={88} block />
          <Skeleton h={88} block />
          <Skeleton h={88} block />
        </Grid>
        <Skeleton h={240} block />
      </SkeletonGroup>
    );
  if (q.error instanceof NotAvailable) return <EmptyState title="Not available">This page is only for the team.</EmptyState>;
  if (q.isError) return <ErrorState title="Couldn't load these numbers" onRetry={() => void q.refetch()} />;
  return <>{children(q.data)}</>;
}

const NoData = ({ what }: { what: string }) => (
  <EmptyState title={`No ${what} yet`} compact>
    The rollup runs hourly. Numbers appear once players have entered tickets.
  </EmptyState>
);

function PlayersPanel({ days }: { days: Range }) {
  const q = useQuery({
    queryKey: ["analytics", "players", days],
    queryFn: () => getPlayers(days),
    placeholderData: keepPreviousData,
    staleTime: 300_000,
  });
  return (
    <Async q={q}>
      {(p) => {
        if (!p.days.length) return <NoData what="players" />;
        const last = p.days[p.days.length - 1];
        const peak = Math.max(1, ...p.days.map((d) => d.dau));
        const recent = p.days.slice(-14);
        return (
          <Stack gap={5}>
            <StatGrid>
              <Stat label="Players today" value={num(last?.dau ?? 0)} hint={`${num(last?.newPlayers ?? 0)} new`} />
              <Stat label="Last 7 days" value={num(last?.wau ?? 0)} />
              <Stat label="Last 30 days" value={num(last?.mau ?? 0)} />
              <Stat
                label="Tickets per player"
                value={p.ticketsPerPlayer == null ? "–" : p.ticketsPerPlayer.toFixed(1)}
                hint={`over ${days} days`}
              />
            </StatGrid>
            <Grid min={420}>
              <Card title="Players per day">
                <Stack gap={1}>
                  {recent.map((d) => (
                    <Meter key={d.day} label={dayLabel(d.day)} value={d.dau} max={peak} text={num(d.dau)} />
                  ))}
                </Stack>
              </Card>
              <Card title="Modes and vault sizes">
                <Stack gap={4}>
                  <DataTable
                    caption="Tickets by mode"
                    rows={p.byMode}
                    rowKey={(r) => r.mode}
                    columns={[
                      { key: "mode", label: "Mode", render: (r) => r.mode },
                      { key: "tickets", label: "Tickets", align: "end", render: (r) => num(r.tickets) },
                      { key: "pd", label: "Player-days", align: "end", render: (r) => num(r.playerDays) },
                    ]}
                  />
                  <DataTable
                    caption={`Vault sizes, ${num(p.vaults.total)} vaults`}
                    rows={p.vaults.sizes}
                    rowKey={(r) => r.bucket}
                    columns={[
                      { key: "b", label: "Tickets in the vault", render: (r) => r.bucket },
                      { key: "v", label: "Vaults", align: "end", render: (r) => num(r.vaults) },
                    ]}
                  />
                </Stack>
              </Card>
            </Grid>
            <DataTable
              caption="Players and tickets by day"
              rows={[...p.days].reverse()}
              rowKey={(r) => r.day}
              columns={[
                { key: "day", label: "Day", render: (r) => dayLabel(r.day) },
                { key: "dau", label: "Players", align: "end", render: (r) => num(r.dau) },
                { key: "new", label: "New", align: "end", render: (r) => num(r.newPlayers) },
                { key: "ret", label: "Returning", align: "end", render: (r) => num(r.returningPlayers) },
                { key: "wau", label: "7 days", align: "end", render: (r) => num(r.wau) },
                { key: "mau", label: "30 days", align: "end", render: (r) => num(r.mau) },
                { key: "t", label: "Tickets", align: "end", render: (r) => num(r.tickets) },
              ]}
            />
            <p className="fine">{agoText(p.updatedAt)}</p>
          </Stack>
        );
      }}
    </Async>
  );
}

function RetentionPanel() {
  const r = useQuery({ queryKey: ["analytics", "retention"], queryFn: getRetention, staleTime: 300_000 });
  const f = useQuery({ queryKey: ["analytics", "funnel"], queryFn: getFunnel, staleTime: 300_000 });
  return (
    <Stack gap={5}>
      <Async q={r}>
        {(p) => (
          <Stack gap={5}>
            {p.churn ? (
              <StatGrid>
                <Stat label="Players ever seen" value={num(p.churn.total)} />
                <Stat label="Active, last 14 days" value={num(p.churn.active)} />
                <Stat label="Churned" value={num(p.churn.churned)} hint="no ticket in 14 days" />
              </StatGrid>
            ) : null}
            {p.cohorts.length ? (
              <DataTable
                caption="Players who came back, by the week of their first ticket"
                rows={p.cohorts}
                rowKey={(c) => c.week}
                columns={[
                  { key: "w", label: "First-ticket week", render: (c) => dayLabel(c.week) },
                  { key: "s", label: "Players", align: "end", render: (c) => num(c.size) },
                  { key: "d1", label: "Next day", align: "end", render: (c) => retained(c.d1) },
                  { key: "d7", label: "After 7 days", align: "end", render: (c) => retained(c.d7) },
                  { key: "d30", label: "After 30 days", align: "end", render: (c) => retained(c.d30) },
                ]}
              />
            ) : (
              <NoData what="retention" />
            )}
            <p className="fine">Weeks with fewer than 5 new players are merged into "Other weeks". {agoText(p.updatedAt)}</p>
          </Stack>
        )}
      </Async>
      <Section title="From sign-in to repeat play" level={3}>
        <Async q={f}>
          {(p) =>
            p.weeks.length ? (
              <DataTable
                caption="Sign-in to first ticket to repeat play, by sign-in week"
                rows={p.weeks}
                rowKey={(w) => w.week}
                columns={[
                  { key: "w", label: "Sign-in week", render: (w) => dayLabel(w.week) },
                  { key: "si", label: "Signed in", align: "end", render: (w) => num(w.signedIn) },
                  {
                    key: "ft",
                    label: "First ticket",
                    align: "end",
                    render: (w) => `${num(w.firstTicket)} (${share(w.signedIn ? w.firstTicket / w.signedIn : null)})`,
                  },
                  {
                    key: "days",
                    label: "Days to first ticket",
                    align: "end",
                    render: (w) => (w.avgDaysToFirstTicket == null ? "–" : w.avgDaysToFirstTicket.toFixed(1)),
                  },
                  { key: "sd", label: "2 days played", align: "end", render: (w) => num(w.secondDay) },
                  { key: "rg", label: "3 days played", align: "end", render: (w) => num(w.regular) },
                ]}
              />
            ) : (
              <NoData what="funnel numbers" />
            )
          }
        </Async>
      </Section>
    </Stack>
  );
}

function CrowdPanel({ days }: { days: Range }) {
  const q = useQuery({
    queryKey: ["analytics", "crowd", days],
    queryFn: () => getCrowd(days),
    placeholderData: keepPreviousData,
    staleTime: 300_000,
  });
  return (
    <Async q={q}>
      {(p) =>
        p.days.length ? (
          <Stack gap={4}>
            <DataTable
              caption="Crowd calls by day"
              rows={[...p.days].reverse()}
              rowKey={(d) => d.day}
              columns={[
                { key: "day", label: "Day", render: (d) => dayLabel(d.day) },
                { key: "r", label: "Vaults", align: "end", render: (d) => num(d.rounds) },
                { key: "y", label: "Calls answered YES", align: "end", render: (d) => share(d.yesShare) },
                { key: "c", label: "Calls with 70% agreement", align: "end", render: (d) => share(d.consensusShare) },
                { key: "m", label: "Majority was right", align: "end", render: (d) => share(d.majorityRightShare) },
              ]}
            />
            <p className="fine">{agoText(p.updatedAt)}</p>
          </Stack>
        ) : (
          <NoData what="crowd numbers" />
        )
      }
    </Async>
  );
}

function EngagementPanel({ days }: { days: Range }) {
  const q = useQuery({
    queryKey: ["analytics", "engagement", days],
    queryFn: () => getEngagement(days),
    placeholderData: keepPreviousData,
    staleTime: 300_000,
  });
  return (
    <Async q={q}>
      {(p) => {
        const joins = p.days.reduce((n, d) => n + d.joins, 0);
        const posts = p.days.reduce((n, d) => n + d.posts, 0);
        const pub = p.days.reduce((n, d) => n + d.publicPosts, 0);
        if (!joins && !posts && !pub && !p.tournaments.entries) return <NoData what="community activity" />;
        return (
          <Stack gap={5}>
            <StatGrid>
              <Stat label="Community joins" value={num(joins)} hint={`over ${days} days`} />
              <Stat label="Community posts" value={num(posts)} />
              <Stat label="Public posts and replies" value={num(pub)} />
              <Stat
                label="Tournament entries"
                value={p.tournaments.live ? num(p.tournaments.entries) : "–"}
                hint={p.tournaments.live ? undefined : "tournaments are not live yet"}
              />
            </StatGrid>
            {p.communities.length ? (
              <DataTable
                caption="Joins and posts by community"
                rows={p.communities}
                rowKey={(c) => c.id}
                columns={[
                  { key: "id", label: "Community", render: (c) => (c.id === "other" ? "Other communities" : c.id) },
                  { key: "j", label: "Joins", align: "end", render: (c) => num(c.joins) },
                  { key: "p", label: "Posts", align: "end", render: (c) => num(c.posts) },
                ]}
              />
            ) : null}
            <p className="fine">
              Only public communities are named. Communities with fewer than 5 active players are merged into "Other".{" "}
              {agoText(p.updatedAt)}
            </p>
          </Stack>
        );
      }}
    </Async>
  );
}

const neuronText = (used: number, cap: number) => `${num(used)} of ${num(cap)}`;

function AiBody({ a }: { a: AnalyticsAiPanel }) {
  if (!a.available)
    return (
      <Notice tone="info" title="The assistant is not reporting yet">
        Its tables are not in this database. Eval results and thumbs appear here once it ships.
      </Notice>
    );
  return (
    <Stack gap={5}>
      <StatGrid>
        <Stat label="Answers from cache" value={share(a.cacheHitRate)} />
        <Stat label="Template fallbacks" value={share(a.fallbackRate)} />
        <Stat label="Thumbs up" value={num(a.thumbs.up)} hint={`${num(a.thumbs.down)} down`} />
        <Stat
          label="Eval pass rate"
          value={share(a.evalPassRate)}
          hint={a.evalRunAt ? new Date(a.evalRunAt * 1000).toLocaleDateString("en-GB") : "no run yet"}
        />
      </StatGrid>
      <Card title="Neurons used today">
        <Stack gap={1}>
          {a.neurons.map((n) => (
            <Meter key={n.bucket} label={n.bucket} value={n.used} max={n.cap} text={neuronText(n.used, n.cap)} warnAt={0.7} />
          ))}
          <Meter label="All buckets" value={a.totalUsed} max={a.totalCap} text={neuronText(a.totalUsed, a.totalCap)} warnAt={0.7} />
        </Stack>
      </Card>
      <p className="fine">
        {a.askers == null ? "Asker counts are not available." : `${num(a.askers)} players asked ${num(a.questions ?? 0)} questions today.`}{" "}
        Questions and answers are never stored here.
      </p>
    </Stack>
  );
}

function AiPanel() {
  const q = useQuery({ queryKey: ["analytics", "ai"], queryFn: getAi, staleTime: 300_000 });
  return <Async q={q}>{(a) => <AiBody a={a} />}</Async>;
}

export function AnalyticsPage() {
  const [tab, setTab] = useState("players");
  const [days, setDays] = useState<Range>(30);
  const ranged = tab === "players" || tab === "crowd" || tab === "engagement";
  return (
    <Page width="wide">
      <PageHeader
        title="Analytics"
        description="Aggregates from our own tables. Nobody is named here, and groups of fewer than 5 players are merged."
        badge={<Badge tone="outline">Team only</Badge>}
      />
      <Stack gap={4}>
        <Tabs items={TABS} value={tab} onChange={setTab} label="Analytics view" idBase="an" />
        {ranged && (
          <Field label="Period">
            {(p) => (
              <Select {...p} value={String(days)} onChange={(e) => setDays(Number(e.target.value) as Range)}>
                {RANGES.map((d) => (
                  <option key={d} value={d}>
                    Last {d} days
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <TabPanel idBase="an" id="players" value={tab}>
          <Section title="Players">
            <PlayersPanel days={days} />
          </Section>
        </TabPanel>
        <TabPanel idBase="an" id="retention" value={tab}>
          <Section title="Retention and repeat play">
            <RetentionPanel />
          </Section>
        </TabPanel>
        <TabPanel idBase="an" id="crowd" value={tab}>
          <Section title="Crowd calls">
            <CrowdPanel days={days} />
          </Section>
        </TabPanel>
        <TabPanel idBase="an" id="engagement" value={tab}>
          <Section title="Communities and tournaments">
            <EngagementPanel days={days} />
          </Section>
        </TabPanel>
        <TabPanel idBase="an" id="ai" value={tab}>
          <Section title="AI health">
            <AiPanel />
          </Section>
        </TabPanel>
      </Stack>
    </Page>
  );
}
