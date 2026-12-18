// /oracle (flag `oracle_panel`): the prices a vault settles on, straight from the Pyth accounts the
// program reads, and whether those feeds are alive. Read-only; nothing here moves money.
import { Navigate } from "react-router";
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Grid,
  Notice,
  Page,
  PageHeader,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { extrasBase, type FeedStatus } from "./api";
import { useOracleStatus } from "./hooks";
import { ageText, feedProblem, formatPrice, verdictLabel, verdictTone } from "./logic";

export function OraclePage() {
  if (!useFlag("oracle_panel")) return <Navigate to="/" replace />;
  return <Oracle />;
}

function FeedCard({ f }: { f: FeedStatus }) {
  const problem = feedProblem(f);
  return (
    <Card
      title={f.symbol}
      actions={
        <Badge tone={verdictTone(f.verdict)} dot>
          {verdictLabel[f.verdict]}
        </Badge>
      }
    >
      <Stack gap={4}>
        <Stat
          label="Price (USD)"
          value={formatPrice(f.price, f.expo)}
          hint={f.publishTime ? `The price was ${ageText(f.ageSecs)} at our last check` : undefined}
        />
        <StatGrid>
          <Stat label="Uncertainty" value={f.confidenceBps === null ? "None yet" : `±${(f.confidenceBps / 100).toFixed(2)}%`} />
          <Stat
            label="Last check"
            value={f.checkedAt ? new Date(f.checkedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Never"}
          />
        </StatGrid>
        {problem && <Notice tone="signal">{problem}</Notice>}
      </Stack>
    </Card>
  );
}

function Oracle() {
  const q = useOracleStatus();
  const data = q.data;
  return (
    <Page width="wide">
      <PageHeader
        title="Oracle prices"
        description="Every vault settles on the SOL and BTC prices below. We read them from the same accounts the Safecrack program reads, so you can check them yourself."
        badge={
          data ? (
            <Badge tone={verdictTone(data.overall)} dot>
              {data.overall === "fresh" ? "All feeds fresh" : "Needs a look"}
            </Badge>
          ) : undefined
        }
      />
      {!extrasBase() || (q.isFetched && !data && !q.isError) ? (
        <EmptyState icon="Info" title="The oracle panel isn't on this server yet">
          When it is, you will see the SOL and BTC prices a vault settles on, and whether they are up to date.
        </EmptyState>
      ) : q.isError ? (
        <ErrorState title="Couldn't load the prices" onRetry={() => void q.refetch()}>
          Nothing is wrong with your tickets or play-USDC. Try again in a moment.
        </ErrorState>
      ) : !data ? (
        <SkeletonGroup label="Loading prices">
          <Grid min={320}>
            {[0, 1].map((i) => (
              <Card key={i}>
                <Stack gap={4}>
                  <Skeleton h={20} w="40%" />
                  <Skeleton h={44} w="60%" />
                  <Skeleton h={40} />
                </Stack>
              </Card>
            ))}
          </Grid>
        </SkeletonGroup>
      ) : (
        <Stack gap={6}>
          <Grid min={320}>
            {data.feeds.map((f) => (
              <FeedCard key={f.feed} f={f} />
            ))}
          </Grid>
          <Section title="How a price is accepted" level={2}>
            <Card tone="sunken">
              <Stack gap={3}>
                <p>
                  A vault settles on a price only if it was published within {data.windowSecs / 60} minutes after the lock or the end, and
                  only if the uncertainty is under {(data.maxConfidenceBps / 100).toFixed(2)}% of the price. The program checks both, so the
                  panel shows the same rules.
                </p>
                <p className="fine">We check every 5 minutes. If a check fails we keep the last price and mark it stale.</p>
              </Stack>
            </Card>
          </Section>
        </Stack>
      )}
    </Page>
  );
}
