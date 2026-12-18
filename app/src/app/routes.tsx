// URL routes for the app under /play/. Today's tabs, plus placeholders later waves fill in.
// A shared link (?tail=) opens on Tail; ?api= is read before the router starts (lib/api).

import { lazy, Suspense } from "react";
import { createBrowserRouter, redirect, type RouteObject } from "react-router";
import { ChallengePage as DuelPage } from "../features/challenges/ChallengePage";
import { ChallengesPage as DuelsPage } from "../features/challenges/ChallengesPage";
import { ComposePage } from "../features/challenges/ComposePage";
import { VersusPage } from "../features/challenges/VersusPage";
import { ChatHomePage, ChatRoomPage } from "../features/chat/ChatPage";
import { GroupPage } from "../features/chat/Groups";
import { MessagesPage, RequestsPage } from "../features/chat/MessagesPage";
import { CommunitiesPage } from "../features/communities/CommunitiesPage";
import { DevelopersRoute } from "../features/developers/routes";
import { CommunityPage } from "../features/communities/CommunityPage";
import { CreateCommunity } from "../features/communities/CreateCommunity";
import { useFlag } from "../lib/flags";
import { LegalLayout } from "../features/legal/LegalLayout";
import { LegalPage } from "../features/legal/LegalPage";
import { PlayLimitsPage } from "../features/play-limits/PlayLimitsPage";
import { LeaderboardPage } from "../features/leaderboards/LeaderboardPage";
import { AnalyticsRoute } from "../features/analytics/routes";
import { HowItWorksRoute } from "../features/assistant/HowItWorksRoute";
import { InsightsRoute, RoundRoute } from "../features/insights/routes";
import { ChallengePage } from "../features/community-challenges/ChallengePage";
import { ChallengesPage } from "../features/community-challenges/ChallengesPage";
import { LivePage } from "../features/live/LivePage";
import { InboxPage } from "../features/notifications/InboxPage";
import { PrefsPage } from "../features/notifications/PrefsPage";
import { ModesPage } from "../features/modes/ModesPage";
import { ModeVaultPage } from "../features/modes/ModeVaultPage";
import { AdminRoute, ApplyRoute, DashboardRoute, HomeRoute, PRoute } from "../features/partners/routes";
import { Placeholder, VaultRound } from "../features/placeholders/Placeholder";
import { InviteLanding, InvitesPage } from "../features/share/InvitePages";
import { MeStatsRoute, PlayerRoute } from "../features/profiles/routes";
import { QuestsPage } from "../features/progression/QuestsPage";
import { StatusPage } from "../features/status/StatusPage";
import { TailPage } from "../features/tail/TailPage";
import { TournamentLive } from "../features/spectate/TournamentLive";
import { WatchPage } from "../features/spectate/WatchPage";
import { VaultPage } from "../features/vault/VaultPage";
import { YouPage } from "../features/you/YouPage";
import { AppShell } from "./AppShell";

/** Communities screens show only with the `communities` flag on; otherwise the old placeholder. */
function Flagged({ title, children }: { title: string; children: React.ReactNode }) {
  return useFlag("communities") ? children : <Placeholder title={title} what="Communities" />;
}
// Safety screens load on demand: they pull in the shared zod schemas the vault screen doesn't need.
const ModPage = lazy(() => import("../features/safety/ModPage").then((m) => ({ default: m.ModPage })));
const SafetySettings = lazy(() => import("../features/safety/SafetySettings").then((m) => ({ default: m.SafetySettings })));
const GuidelinesPage = lazy(() => import("../features/safety/GuidelinesPage").then((m) => ({ default: m.GuidelinesPage })));
const ReportDemo = lazy(() => import("../features/safety/ReportDemo").then((m) => ({ default: m.ReportDemo })));
const later = (el: React.ReactNode) => <Suspense fallback={null}>{el}</Suspense>;

export const routes: RouteObject[] = [
  // Terms, privacy, cookies and responsible play: static, always on, and they don't wait for the game server.
  {
    path: "legal",
    element: <LegalLayout />,
    children: [
      { index: true, loader: () => redirect("/legal/terms") },
      { path: ":doc", element: <LegalPage /> },
    ],
  },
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
      { path: "status", element: <StatusPage /> },
      { path: "live", element: <LivePage /> },
      { path: "you", element: <YouPage /> },
      { path: "assistant", lazy: async () => ({ Component: (await import("../features/assistant/AssistantPage")).AssistantPage }) },
      { path: "notifications", element: <InboxPage /> },
      { path: "settings/notifications", element: <PrefsPage /> },
      // Lazy: the discussions code (and zod, for the shared text rules) loads only on these routes.
      { path: "discuss", lazy: async () => ({ Component: (await import("../features/discussions/DiscussPage")).DiscussPage }) },
      { path: "discuss/:postId", lazy: async () => ({ Component: (await import("../features/discussions/ThreadPage")).ThreadPage }) },
      // /p/:x is a discussion post (a ULID) or a partner page (a slug); PRoute tells them apart.
      { path: "p/:postId", element: <PRoute /> },
      { path: "partners", element: <HomeRoute /> },
      { path: "partners/apply", element: <ApplyRoute /> },
      { path: "partners/admin", element: <AdminRoute /> },
      { path: "partners/:slug", element: <DashboardRoute /> },
      { path: "modes", element: <ModesPage /> },
      { path: "modes/:pool", element: <ModeVaultPage /> },
      { path: "leaderboard", element: <LeaderboardPage /> },
      { path: "insights", element: <InsightsRoute /> },
      { path: "admin/analytics", element: <AnalyticsRoute /> },
      { path: "assistant/how-it-works", element: <HowItWorksRoute /> },
      { path: "vault/:roundId", element: <RoundRoute fallback={<VaultRound />} /> },
      { path: "quests", element: <QuestsPage /> },
      // Extras (oracle panel, credentials, bots and the phone QR): each loads on demand and sends you home with its flag off.
      { path: "oracle", lazy: async () => ({ Component: (await import("../features/extras/OraclePage")).OraclePage }) },
      { path: "me/credentials", lazy: async () => ({ Component: (await import("../features/extras/CredentialsPage")).CredentialsPage }) },
      { path: "connect", lazy: async () => ({ Component: (await import("../features/extras/ConnectPage")).ConnectPage }) },
      { path: "u/:handle", element: <PlayerRoute /> },
      { path: "me/stats", element: <MeStatsRoute /> },
      {
        path: "communities",
        element: (
          <Flagged title="Communities">
            <CommunitiesPage />
          </Flagged>
        ),
      },
      {
        path: "communities/new",
        element: (
          <Flagged title="Communities">
            <CreateCommunity />
          </Flagged>
        ),
      },
      {
        path: "c/:community",
        element: (
          <Flagged title="Community">
            <CommunityPage />
          </Flagged>
        ),
      },
      { path: "watch/:target", element: <WatchPage /> },
      { path: "t/:tournament/live", element: <TournamentLive /> },
      { path: "challenges/c", element: <ChallengesPage /> },
      { path: "challenges/c/:id", element: <ChallengePage /> },
      // Teams: lazy, and each screen is behind the `teams` flag (features/teams/routes.tsx).
      { path: "teams", lazy: async () => ({ Component: (await import("../features/teams/routes")).TeamsRoute }) },
      { path: "teams/new", lazy: async () => ({ Component: (await import("../features/teams/routes")).NewTeamRoute }) },
      { path: "team/:slug", lazy: async () => ({ Component: (await import("../features/teams/routes")).TeamRoute }) },
      { path: "team/:slug/manage", lazy: async () => ({ Component: (await import("../features/teams/routes")).ManageRoute }) },
      { path: "team/:slug/matches", lazy: async () => ({ Component: (await import("../features/teams/routes")).MatchesRoute }) },
      { path: "team/:slug/matches/:id", lazy: async () => ({ Component: (await import("../features/teams/routes")).MatchRoute }) },
      // Lazy: the tournaments screens (and the shared scoring code) load only on these routes.
      { path: "t", lazy: async () => ({ Component: (await import("../features/tournaments/routes")).TournamentsRoute }) },
      { path: "t/:tournament", lazy: async () => ({ Component: (await import("../features/tournaments/routes")).TournamentRoute }) },
      {
        path: "t/:tournament/standings",
        lazy: async () => ({ Component: (await import("../features/tournaments/routes")).StandingsRoute }),
      },
      { path: "t/:tournament/prizes", lazy: async () => ({ Component: (await import("../features/tournaments/routes")).PrizesRoute }) },
      { path: "r/:code", element: <InviteLanding /> },
      { path: "me/invites", element: <InvitesPage /> },
      { path: "challenges", element: <DuelsPage /> },
      { path: "challenges/new", element: <ComposePage /> },
      { path: "challenges/:id", element: <DuelPage /> },
      { path: "ch/:id", element: <DuelPage /> },
      { path: "vs/:a", element: <VersusPage /> },
      { path: "vs/:a/:b", element: <VersusPage /> },
      { path: "chat", element: <ChatHomePage /> },
      { path: "chat/:roomId", element: <ChatRoomPage /> },
      { path: "messages", element: <MessagesPage /> },
      { path: "messages/requests", element: <RequestsPage /> },
      { path: "groups/:id", element: <GroupPage /> },
      { path: "mod", element: later(<ModPage />) },
      { path: "mod/try", element: later(<ReportDemo />) },
      { path: "settings/safety", element: later(<SafetySettings />) },
      { path: "settings/play-limits", element: <PlayLimitsPage /> },
      { path: "guidelines", element: later(<GuidelinesPage />) },
      // Dev only: shows every shared UI part. Redirects home unless the ui_gallery flag is on (?flags=ui_gallery).
      { path: "ui", lazy: async () => ({ Component: (await import("../features/ui-gallery/UiGallery")).UiGallery }) },
      { path: "developers", element: <DevelopersRoute /> },
      { path: "developers/:section", element: <DevelopersRoute /> },
      { path: "dev", loader: () => redirect("/developers") },
      { path: "*", loader: () => redirect("/") },
    ],
  },
];

/** The app lives at <base>play/, e.g. /play on the Worker and /safecrack/play on GitHub Pages. */
export const basename = `${import.meta.env.BASE_URL}play`;

export const makeRouter = () => createBrowserRouter(routes, { basename });
