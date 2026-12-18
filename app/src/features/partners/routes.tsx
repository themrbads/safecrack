// Route elements for partners. Every one checks the `partners` flag itself and shows "Not available"
// with it off, so shared links never land on a half-built page and no partner branding renders.
import { Navigate, useParams } from "react-router";
import { AdminRoute } from "./AdminPage";
import { ApplyRoute } from "./ApplyPage";
import { DashboardRoute } from "./DashboardPage";
import { HomeRoute } from "./HomePage";
import { PublicRoute } from "./PublicPage";

export { AdminRoute, ApplyRoute, DashboardRoute, HomeRoute };

/** Discussion post ids are uppercase (ULIDs), partner slugs are always lowercase, so /p/:x is
 *  both: anything with a capital letter is an old post link and goes to the thread. */
const POST_ID = /[A-Z]/;
export function PRoute() {
  const x = useParams().postId ?? "";
  return POST_ID.test(x) ? <Navigate to={`/discuss/${x}`} replace /> : <PublicRoute slug={x} />;
}
