// Small pieces the team screens share. Everything visible is a part from components/ui.
import type { ProfileCard } from "@safecrack/shared";
import type { TeamStatsView, TeamSummary } from "@safecrack/shared/teams";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { EmptyState, ListRow, Page, PageHeader, Skeleton, SkeletonGroup, Badge, LinkButton } from "../../components/ui";
import { currentAccount } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { plural } from "../../lib/format";
import { Crest } from "./Crest";
import "./teams.css";

/** The signed-in wallet, or null. Used only to decide what to offer; the server checks every action. */
export function useSignedIn() {
  const q = useQuery({ queryKey: ["account"], queryFn: () => currentAccount(), staleTime: 60_000 });
  return { signedIn: !!q.data, ready: !q.isPending };
}

/** Shown in place of every team screen while the flag is off, and when the server says teams are not open. */
export function TeamsOff() {
  return (
    <Page width="narrow">
      <PageHeader title="Teams" />
      <EmptyState icon="Alert" title="Teams aren't open yet" action={<LinkButton to="/">Back to the open vault</LinkButton>}>
        Play a vault together with friends. We'll open teams soon.
      </EmptyState>
    </Page>
  );
}

export function TeamsGate({ children }: { children: ReactNode }) {
  return useFlag("teams") ? children : <TeamsOff />;
}

/** The name to print for a card without a wallet: display name, @handle, or "Hidden player". */
export function playerName(card: Omit<ProfileCard, "wallet">): string {
  return card.displayName || (card.handle ? `@${card.handle}` : "Hidden player");
}

export const accuracyText = (a: number | null | undefined) => (a == null ? "–" : `${Math.round(a * 100)}%`);

export const dateText = (secs: number) =>
  new Date(secs * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export const dateTimeText = (secs: number) =>
  new Date(secs * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function TeamListRow({ team, meta, trailing, to }: { team: TeamSummary; meta?: ReactNode; trailing?: ReactNode; to?: string }) {
  return (
    <ListRow
      to={to ?? `/team/${team.slug}`}
      leading={<Crest colour={team.colour} emblem={team.emblem} size="sm" />}
      title={
        <>
          {team.name} <span className="tm-tag">[{team.tag}]</span>
        </>
      }
      meta={meta ?? plural(team.memberCount, "member")}
      trailing={trailing ?? (team.visibility === "private" ? <Badge tone="outline">Private</Badge> : undefined)}
    />
  );
}

export const roleLabel = (r: string) => (r === "captain" ? "Captain" : r === "officer" ? "Officer" : "Member");

export const rankText = (rank: number | null) => (rank == null ? "Unranked" : `#${rank}`);

export function statsLine(s: TeamStatsView): string {
  if (!s.ranked) return `${plural(s.rounds, "round")} played together`;
  return `${accuracyText(s.accuracy)} accuracy over ${plural(s.rounds, "round")}`;
}

/** Placeholder rows shaped like a list of teams. */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <SkeletonGroup label="Loading teams">
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
        <Skeleton key={i} h={64} block />
      ))}
    </SkeletonGroup>
  );
}
