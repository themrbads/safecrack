// Route elements for /insights and /vault/:roundId. With the `insights` flag off the app keeps
// what it had (a placeholder, and the recent-vaults page); the insights code loads only when on.

import { lazy, type ReactNode, Suspense } from "react";
import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";

const InsightsPage = lazy(() => import("./InsightsPage").then((m) => ({ default: m.InsightsPage })));
const RoundPage = lazy(() => import("./RoundPage").then((m) => ({ default: m.RoundPage })));

const loading = <p className="fine page">Loading…</p>;

export function InsightsRoute() {
  if (!useFlag("insights")) return <Placeholder title="Insights" what="Insights" />;
  return (
    <Suspense fallback={loading}>
      <InsightsPage />
    </Suspense>
  );
}

export function RoundRoute({ fallback }: { fallback: ReactNode }) {
  if (!useFlag("insights")) return fallback;
  return (
    <Suspense fallback={loading}>
      <RoundPage />
    </Suspense>
  );
}
