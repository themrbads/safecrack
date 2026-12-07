// The cached SOL and BTC price brief (roadmap 7.2). Behind the `ai_market` flag; the Worker
// answers 404 while FEATURE_AI_MARKET is off, and then this shows nothing at all. The page only
// reads a stored row: it never starts a model call.
import { MARKET_DISCLAIMER, type MarketBriefView, type VolatilityLabel } from "@safecrack/shared";
import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Grid,
  List,
  ListRow,
  Notice,
  Section,
  Skeleton,
  SkeletonGroup,
  SkeletonText,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { AiApiError, retryUnlessAbsent } from "../../lib/ai-api";
import { useFlag } from "../../lib/flags";
import { ago, dollars, pct } from "../../lib/format";
import { marketBrief } from "./api";

const VOL_TONE: Record<VolatilityLabel, "neutral" | "outline" | "ink"> = { calm: "neutral", normal: "outline", wild: "ink" };
const move = (n: number | null) => (n === null ? "–" : pct(n));

export function BriefCard({ b }: { b: MarketBriefView }) {
  return (
    <Card
      title={b.asset}
      actions={
        <>
          <Badge tone={VOL_TONE[b.volatility]}>{b.volatility}</Badge>
          <Badge tone={b.source === "ai" ? "ink" : "neutral"}>{b.source === "ai" ? "AI" : "Template"}</Badge>
        </>
      }
    >
      <Stack gap={4}>
        <StatGrid>
          <Stat label="Price" value={dollars(b.price)} />
          <Stat label="15 min" value={move(b.change.m15)} />
          <Stat label="1 h" value={move(b.change.h1)} />
          <Stat label="24 h" value={move(b.change.h24)} />
        </StatGrid>
        <p>
          <strong>{b.headline}</strong>
        </p>
        {b.bullets.length > 0 && (
          <List label={`${b.asset} brief`}>
            {b.bullets.map((t) => (
              <ListRow key={t} title={t} />
            ))}
          </List>
        )}
        {b.source === "template" && <Notice tone="info">Plain-facts version. The written summary is resting.</Notice>}
        <p className="fine">
          {b.caveat || MARKET_DISCLAIMER} Updated {ago(b.updatedAt)}.
        </p>
      </Stack>
    </Card>
  );
}

/** `roundId`: on a vault page, show only the brief written for that vault (nothing when there is none). */
export function MarketPanel({ roundId }: { roundId?: number }) {
  const on = useFlag("ai_market");
  const q = useQuery({ queryKey: ["ai-market-brief"], queryFn: marketBrief, enabled: on, retry: retryUnlessAbsent, staleTime: 60_000 });
  if (!on) return null;
  if (q.error instanceof AiApiError && q.error.absent) return null;

  const briefs = (q.data?.briefs ?? []).filter((b) => roundId === undefined || b.roundId === roundId);
  if (roundId !== undefined && q.isSuccess && briefs.length === 0) return null;

  return (
    <Section title="SOL and BTC price brief" description="Written from our own price data once per vault." level={2}>
      {q.isPending && (
        <Grid min={320}>
          {["SOL", "BTC"].map((a) => (
            <SkeletonGroup key={a} label="Loading the price brief">
              <Card>
                <Skeleton w={80} h={24} />
                <Skeleton h={64} block />
                <SkeletonText lines={3} />
              </Card>
            </SkeletonGroup>
          ))}
        </Grid>
      )}
      {q.isError && <ErrorState title="Couldn't load the price brief" onRetry={() => void q.refetch()} />}
      {q.isSuccess && briefs.length === 0 && <EmptyState title="No brief yet">The first one appears after a vault settles.</EmptyState>}
      {briefs.length > 0 && (
        <Grid min={320}>
          {briefs.map((b) => (
            <BriefCard key={b.asset} b={b} />
          ))}
        </Grid>
      )}
    </Section>
  );
}
