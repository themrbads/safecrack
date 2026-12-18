// /admin/analytics. With the `analytics_admin` flag off the route says "Not available" and the
// dashboard code is never loaded. The Worker checks FEATURE_ANALYTICS and ADMIN_WALLETS again.

import { lazy, Suspense } from "react";
import { EmptyState, Page, PageHeader, Skeleton, SkeletonGroup } from "../../components/ui";
import { useFlag } from "../../lib/flags";

const AnalyticsPage = lazy(() => import("./AnalyticsPage").then((m) => ({ default: m.AnalyticsPage })));

export function NotAvailablePage({ title }: { title: string }) {
  return (
    <Page width="narrow">
      <PageHeader title={title} />
      <EmptyState title="Not available">This page is not open right now.</EmptyState>
    </Page>
  );
}

export function AnalyticsRoute() {
  if (!useFlag("analytics_admin")) return <NotAvailablePage title="Analytics" />;
  return (
    <Suspense
      fallback={
        <Page width="wide">
          <SkeletonGroup>
            <Skeleton h={48} block />
            <Skeleton h={240} block />
          </SkeletonGroup>
        </Page>
      }
    >
      <AnalyticsPage />
    </Suspense>
  );
}
