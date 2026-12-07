// /status: one page for "is Safecrack healthy". Overall state, a row per part, the last 24 hours
// and the SLO numbers (docs/ops/slos.md). Reads GET /api/v1/status, which the Worker builds from
// the minute sampler, so a crowd here never costs a probe. Behind the `status_page` flag.
import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Card,
  ErrorState,
  Grid,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Section,
  SkeletonGroup,
  Skeleton,
  Stack,
  Stat,
  StatGrid,
  EmptyState,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { updatedAgo } from "../leaderboards/api";
import { Placeholder } from "../placeholders/Placeholder";
import { fetchStatus, HEADLINE, HEALTH_LABEL, HEALTH_TONE, pctText, StatusError, type StatusBody } from "./api";
import "./status.css";

export function StatusPage() {
  const on = useFlag("status_page");
  if (!on) return <Placeholder title="Status" what="The status page" />;
  return <Board />;
}

export const useStatus = (enabled = true) =>
  useQuery({
    queryKey: ["status"],
    queryFn: fetchStatus,
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

const REPORT_URL = "https://github.com/themrbads/safecrack/issues/new?title=Status%20problem";

function Board() {
  const q = useStatus();
  return (
    <Page width="wide">
      <PageHeader
        title="Status"
        description="Is Safecrack healthy right now? This page reads the same checks we do."
        badge={
          q.data && (
            <Badge tone={HEALTH_TONE[q.data.status]} dot>
              {HEALTH_LABEL[q.data.status]}
            </Badge>
          )
        }
        actions={
          <LinkButton href={REPORT_URL} variant="ghost" target="_blank" rel="noreferrer">
            Report a problem
          </LinkButton>
        }
      />
      {q.isPending && (
        <SkeletonGroup label="Loading status">
          <Skeleton h={96} />
          <Skeleton h={240} />
        </SkeletonGroup>
      )}
      {q.error && <Failed error={q.error} retry={() => void q.refetch()} />}
      {q.data && <Content s={q.data} />}
    </Page>
  );
}

function Failed({ error, retry }: { error: Error; retry: () => void }) {
  if (error instanceof StatusError && error.status === 404) {
    return <EmptyState title="Status isn't switched on here yet">The vault itself is unaffected. Check back soon.</EmptyState>;
  }
  return <ErrorState title="Couldn't load the status" onRetry={retry} />;
}

function Content({ s }: { s: StatusBody }) {
  const bad = s.components.filter((c) => c.status === "degraded" || c.status === "down");
  return (
    <Stack gap={6}>
      <Card tone="raised" title={HEADLINE[s.status]} titleLevel={2}>
        <Stack gap={2}>
          <span>
            {s.status === "ok" && "Every check passed on the last run."}
            {s.status === "unknown" && "The checks haven't reported lately, so we can't say."}
            {(s.status === "degraded" || s.status === "down") && "Your tickets and wallet are safe. Here is what is affected:"}
          </span>
          {bad.length > 0 && (
            <ul>
              {bad.map((c) => (
                <li key={c.id}>
                  <b>{c.label}.</b> {c.detail}
                </li>
              ))}
            </ul>
          )}
          <span className="fine">{s.updatedAt ? `Checked ${updatedAgo(s.updatedAt)}` : "No checks yet"}</span>
        </Stack>
      </Card>

      {s.load !== "normal" && (
        <Notice tone="signal" title={s.load === "limited" ? "Safecrack is at its daily limit." : "Safecrack is busy."}>
          {s.shed.length > 0 ? `Some extras are paused for now: ${s.shed.join(", ")}.` : "Everything still works."}
        </Notice>
      )}

      <Section title="Parts of Safecrack">
        <List label="Parts of Safecrack">
          {s.components.map((c) => (
            <ListRow
              key={c.id}
              title={c.label}
              meta={c.status === "ok" ? undefined : c.detail}
              trailing={
                <Badge tone={HEALTH_TONE[c.status]} dot>
                  {HEALTH_LABEL[c.status]}
                </Badge>
              }
            />
          ))}
        </List>
      </Section>

      <Section title="Last 24 hours" description="Each cell is ten minutes. Green means everything worked.">
        <Strip strip={s.strip} />
      </Section>

      <Section title="Targets" description="What we promise, and how we are doing over the last 30 days.">
        <Grid min={220}>
          <StatGrid>
            <Stat
              label="Availability"
              value={pctText(s.slo.availability30d !== null ? s.slo.availability30d * 100 : null)}
              hint={`Target ${(s.slo.availabilityTarget * 100).toFixed(1)}%`}
            />
            <Stat label="Error budget used" value={pctText(s.slo.budgetUsedPct, 0)} hint="Past 100% we stop shipping features" />
            <Stat
              label="Vaults settled in 2 min"
              value={pctText(s.slo.roundsOnTime30d.pct, 1)}
              hint={`Target 99% of ${s.slo.roundsOnTime30d.total} vaults`}
            />
            <Stat
              label="Ticket delay (p95)"
              value={s.slo.indexerLagP95 === null ? "No data yet" : `${Math.round(s.slo.indexerLagP95)} s`}
              hint="Target under 90 s"
            />
          </StatGrid>
        </Grid>
      </Section>
    </Stack>
  );
}

/** One cell per ten minutes, oldest first. Cells with no sample (before the first one) stay grey. */
function Strip({ strip }: { strip: StatusBody["strip"] }) {
  const cells = 144;
  const bucket = 600;
  const now = Math.floor(Date.now() / 1000);
  const first = Math.floor(now / bucket) * bucket - (cells - 1) * bucket;
  const byTs = new Map(strip.map((p) => [p.ts, p.state]));
  const bad = strip.filter((p) => p.state === 1 || p.state === 2).length;
  const summary =
    strip.length === 0
      ? "No samples in the last 24 hours."
      : bad === 0
        ? "No problems in the last 24 hours."
        : `${bad} of ${strip.length} ten-minute periods had a problem in the last 24 hours.`;
  return (
    <div>
      <div className="status-strip" role="img" aria-label={summary}>
        {Array.from({ length: cells }, (_, i) => {
          const ts = first + i * bucket;
          const state = byTs.get(ts);
          return <span key={ts} className="status-cell" data-state={state} />;
        })}
      </div>
      <div className="status-axis" aria-hidden="true">
        <span>24 hours ago</span>
        <span>Now</span>
      </div>
      <p className="fine">{summary}</p>
    </div>
  );
}
