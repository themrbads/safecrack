// Route elements for profiles. With the `profiles` flag off they show the placeholder, so
// shared links still land somewhere sensible.

import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";
import { MeStatsPage } from "./MeStatsPage";
import { ProfilePage } from "./ProfilePage";

export function PlayerRoute() {
  return useFlag("profiles") ? <ProfilePage /> : <Placeholder title="Player" what="Player profiles" />;
}

export function MeStatsRoute() {
  return useFlag("profiles") ? <MeStatsPage /> : <Placeholder title="Your stats" what="Your stats page" />;
}
