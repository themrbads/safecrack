// Route elements for the team screens, each behind the `teams` flag. Loaded on demand from app/routes.tsx.
import { CreateTeamPage } from "./CreateTeamPage";
import { DirectoryPage } from "./DirectoryPage";
import { ManagePage } from "./ManagePage";
import { MatchesPage, MatchPage } from "./MatchesPage";
import { TeamsGate } from "./parts";
import { TeamPage } from "./TeamPage";

export const TeamsRoute = () => (
  <TeamsGate>
    <DirectoryPage />
  </TeamsGate>
);
export const NewTeamRoute = () => (
  <TeamsGate>
    <CreateTeamPage />
  </TeamsGate>
);
export const TeamRoute = () => (
  <TeamsGate>
    <TeamPage />
  </TeamsGate>
);
export const ManageRoute = () => (
  <TeamsGate>
    <ManagePage />
  </TeamsGate>
);
export const MatchesRoute = () => (
  <TeamsGate>
    <MatchesPage />
  </TeamsGate>
);
export const MatchRoute = () => (
  <TeamsGate>
    <MatchPage />
  </TeamsGate>
);
