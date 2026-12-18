// Dashboard: analytics for one campaign. Counts only: no wallet, no per-player row, and any number
// that fewer than 5 players stand behind is hidden (ADR 0032). Funding proof is the indexer's
// PotFunded rows from the team's own wallets, each with an explorer link.
import { MIN_PLAYERS_SHOWN } from "@safecrack/shared/partners";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  Notice,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { analytics, type Analytics, type CampaignView } from "./api";
import { atomic, maybe } from "./format";

export function AnalyticsTab({ slug, campaign }: { slug: string; campaign: CampaignView | null }) {
  const q = useQuery({
    queryKey: ["partners", "analytics", slug, campaign?.id],
    queryFn: () => analytics(slug, campaign?.id ?? ""),
    enabled: !!campaign,
    retry: false,
  });
  if (!campaign)
    return (
      <EmptyState icon="Insights" title="No numbers yet">
        Numbers appear once a sponsored vault is live.
      </EmptyState>
    );
  if (q.isPending)
    return (
      <SkeletonGroup>
        <Stack gap={4}>
          <Skeleton h={88} block />
          <Skeleton h={160} block />
        </Stack>
      </SkeletonGroup>
    );
  if (q.isError) return <ErrorState onRetry={() => void q.refetch()} />;
  const a = q.data;
  const hint = (n: number | null) => (n === null ? `Hidden until ${MIN_PLAYERS_SHOWN} players` : undefined);
  return (
    <Stack gap={6}>
      <StatGrid>
        <Stat label="Page views" value={a.totals.views.toLocaleString()} />
        <Stat label="Link clicks" value={a.totals.linkClicks.toLocaleString()} />
        <Stat label="Sign-ups" value={maybe(a.totals.signups)} hint={hint(a.totals.signups)} />
        <Stat label="Tickets" value={maybe(a.totals.tickets)} hint={hint(a.totals.tickets)} />
        <Stat label="Players" value={maybe(a.totals.players)} hint={hint(a.totals.players)} />
        <Stat label="Added to the pot" value={atomic(a.totals.potAdded)} hint="play-USDC from your team" />
      </StatGrid>
      <Section title="Funnel" description="From a visit to a ticket, over the last 30 days." level={2}>
        <Funnel a={a} />
      </Section>
      <Section title="Each day" description="Page views per day." level={2}>
        {a.days.length === 0 ? (
          <EmptyState compact title="Nothing in the last 30 days">
            Counts show up here once people visit your page.
          </EmptyState>
        ) : (
          <DayChart a={a} />
        )}
      </Section>
      <Section title="Pot added by your team" description="Proof comes from the chain, not from this page." level={2}>
        {a.funding.rows.length === 0 ? (
          <EmptyState compact title="No funding seen yet">
            When your team's wallet adds to the pot, the transaction shows here with a link to check it.
          </EmptyState>
        ) : (
          <List label="Funding transactions">
            {a.funding.rows.map((r) => (
              <ListRow
                key={r.signature}
                title={`${atomic(r.amount)} play-USDC`}
                meta={new Date(r.at).toLocaleString()}
                trailing={
                  <a href={r.url} target="_blank" rel="noreferrer">
                    View on explorer
                  </a>
                }
              />
            ))}
          </List>
        )}
      </Section>
      <Notice tone="info">
        Counts only. No wallet or single player is ever shown, and numbers behind fewer than {MIN_PLAYERS_SHOWN} players are hidden.
      </Notice>
    </Stack>
  );
}

function Funnel({ a }: { a: Analytics }) {
  const steps: [string, number | null][] = [
    ["Page views", a.totals.views],
    ["Link clicks", a.totals.linkClicks],
    ["Sign-ups", a.totals.signups],
    ["Tickets", a.totals.tickets],
    ["Players", a.totals.players],
  ];
  const top = Math.max(1, ...steps.map(([, n]) => n ?? 0));
  return (
    <Card>
      <ol className="pt-funnel" aria-label="Funnel">
        {steps.map(([label, n]) => (
          <li key={label}>
            <span>{label}</span>
            <span className="pt-funnel-bar" aria-hidden="true">
              <i style={{ width: `${n === null ? 0 : Math.max(2, Math.round((n / top) * 100))}%` }} />
            </span>
            <span className="num">{n === null ? "Under 5" : n.toLocaleString()}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function DayChart({ a }: { a: Analytics }) {
  const days = a.days.slice(-30);
  const max = Math.max(1, ...days.map((d) => d.views));
  const W = 600;
  const H = 140;
  const step = W / days.length;
  const first = days[0]?.day ?? "";
  const last = days[days.length - 1]?.day ?? "";
  return (
    <Card>
      <svg
        className="pt-chart"
        viewBox={`0 0 ${W} ${H + 24}`}
        role="img"
        aria-label={`Page views per day, ${first} to ${last}, most in a day ${max}`}
      >
        <line className="axis" x1="0" x2={W} y1={H} y2={H} />
        {days.map((d, i) => {
          const h = Math.round((d.views / max) * (H - 8));
          return <rect key={d.day} className="bar" x={i * step + step * 0.15} width={step * 0.7} y={H - h} height={h} />;
        })}
        <text x="0" y={H + 16}>
          {first}
        </text>
        <text x={W} y={H + 16} textAnchor="end">
          {last}
        </text>
      </svg>
    </Card>
  );
}
