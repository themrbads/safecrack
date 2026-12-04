// URL routes for the app under /play/. Today's tabs, plus placeholders later waves fill in.
// A shared link (?tail=) opens on Tail; ?api= is read before the router starts (lib/api).

import { createBrowserRouter, redirect, type RouteObject } from "react-router";
import { LeaderboardPage } from "../features/leaderboards/LeaderboardPage";
import { InsightsRoute, RoundRoute } from "../features/insights/routes";
import { LivePage } from "../features/live/LivePage";
import { InboxPage } from "../features/notifications/InboxPage";
import { PrefsPage } from "../features/notifications/PrefsPage";
import { ModesPage } from "../features/modes/ModesPage";
import { ModeVaultPage } from "../features/modes/ModeVaultPage";
import { Placeholder, VaultRound } from "../features/placeholders/Placeholder";
import { QuestsPage } from "../features/progression/QuestsPage";
import { TailPage } from "../features/tail/TailPage";
import { VaultPage } from "../features/vault/VaultPage";
import { YouPage } from "../features/you/YouPage";
import { AppShell } from "./AppShell";

export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    // The index loader (the ?tail= redirect) runs before the first render; nothing to show meanwhile.
    HydrateFallback: () => null,
    children: [
      {
        index: true,
        loader: ({ request }) => {
          const url = new URL(request.url);
          return url.searchParams.get("tail") ? redirect(`/tail${url.search}`) : null;
        },
        element: <VaultPage />,
      },
      { path: "tail", element: <TailPage /> },
      { path: "live", element: <LivePage /> },
      { path: "you", element: <YouPage /> },
      { path: "notifications", element: <InboxPage /> },
      { path: "settings/notifications", element: <PrefsPage /> },
      // Lazy: the discussions code (and zod, for the shared text rules) loads only on these routes.
      { path: "discuss", lazy: async () => ({ Component: (await import("../features/discussions/DiscussPage")).DiscussPage }) },
      { path: "discuss/:postId", lazy: async () => ({ Component: (await import("../features/discussions/ThreadPage")).ThreadPage }) },
      { path: "p/:postId", lazy: async () => ({ Component: (await import("../features/discussions/ThreadPage")).PostRedirect }) },
      { path: "modes", element: <ModesPage /> },
      { path: "modes/:pool", element: <ModeVaultPage /> },
      { path: "leaderboard", element: <LeaderboardPage /> },
      { path: "insights", element: <InsightsRoute /> },
      { path: "vault/:roundId", element: <RoundRoute fallback={<VaultRound />} /> },
      { path: "quests", element: <QuestsPage /> },
      { path: "u/:handle", element: <Placeholder title="Player" what="Player profiles" /> },
      { path: "c/:community", element: <Placeholder title="Community" what="Communities" /> },
      { path: "t/:tournament", element: <Placeholder title="Tournament" what="Tournaments" /> },
      { path: "dev", element: <Placeholder title="Developers" what="The developer portal" /> },
      { path: "*", loader: () => redirect("/") },
    ],
  },
];

/** The app lives at <base>play/, e.g. /play on the Worker and /safecrack/play on GitHub Pages. */
export const basename = `${import.meta.env.BASE_URL}play`;

export const makeRouter = () => createBrowserRouter(routes, { basename });
