// Route elements for partners. Every one checks the `partners` flag itself and shows "Not available"
// with it off, so shared links never land on a half-built page and no partner branding renders.
import { Navigate, useParams } from "react-router";
import { AdminRoute } from "./AdminPage";
import { ApplyRoute } from "./ApplyPage";
import { DashboardRoute } from "./DashboardPage";
import { HomeRoute } from "./HomePage";
import { PublicRoute } from "./PublicPage";

export { AdminRoute, ApplyRoute, DashboardRoute, HomeRoute };

/** Discussion post ids are 26-character uppercase ULIDs, partner slugs are lowercase, so /p/:x
 *  is both: a post link redirects to the thread, anything else is a partner's public page. */
const POST_ID = /^[0-9A-Z]{26}$/;
export function PRoute() {
  const x = useParams().postId ?? "";
  return POST_ID.test(x) ? <Navigate to={`/discuss/${x}`} replace /> : <PublicRoute slug={x.toLowerCase()} />;
}
