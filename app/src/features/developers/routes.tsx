// /developers/*: the portal. With the `developer_portal` flag off the app keeps its placeholder;
// the portal code loads only when on. The Worker has its own FEATURE_DEVELOPER_PORTAL.

import { lazy, Suspense } from "react";
import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";

const DevelopersPage = lazy(() => import("./DevelopersPage").then((m) => ({ default: m.DevelopersPage })));

export function DevelopersRoute() {
  if (!useFlag("developer_portal")) return <Placeholder title="Developers" what="The developer portal" />;
  return (
    <Suspense fallback={<p className="fine page">Loading…</p>}>
      <DevelopersPage />
    </Suspense>
  );
}
