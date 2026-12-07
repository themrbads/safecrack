// /assistant/how-it-works. Flag `how_it_works` off: "Not available", and the page code never loads.
import { lazy, Suspense } from "react";
import { Page, Skeleton, SkeletonGroup } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { NotAvailablePage } from "../analytics/routes";

const HowItWorks = lazy(() => import("./HowItWorks").then((m) => ({ default: m.HowItWorks })));

export function HowItWorksRoute() {
  if (!useFlag("how_it_works")) return <NotAvailablePage title="How the assistant works" />;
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
      <HowItWorks />
    </Suspense>
  );
}
