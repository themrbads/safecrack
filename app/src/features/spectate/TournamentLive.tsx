// /t/:tournament/live: the tournament's standings plus the live vault round and the room.
// TODO(tournaments-stub): the standings API and its types are not on main yet. This reads the
// agreed GET /api/v1/tournaments/:id/standings shape and shows "Not available" until it exists.
// F3.7.02 and F3.7.08 stay `partial` until the tournaments workstream merges.
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useParams, useSearchParams } from "react-router";
import { EmptyState, ErrorState, List, ListRow, Page, PageHeader, Section, SkeletonGroup, Skeleton } from "../../components/ui";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { SPECTATE_LIMITS } from "@safecrack/shared/spectate";
import { fetchSnapshot } from "./api";
import { Crowd, RoundBlock } from "./WatchPage";
import "./spectate.css";

/** TODO(tournaments-stub): replace with the type from packages/shared/src/tournaments.ts. */
interface StandingRow {
  rank: number;
  name: string;
  href: string | null;
  score: number;
}

async function fetchStandings(id: string): Promise<StandingRow[] | null> {
  const base = accountBase(API);
  if (!base) return null;
  const r = await fetch(`${base}/tournaments/${encodeURIComponent(id)}/standings`);
  if (r.status === 404) return null;
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(errorText(j, r.status));
  return ((j as { standings?: StandingRow[] }).standings ?? []).slice(0, 50);
}

export function TournamentLive() {
  const on = useFlag("spectator");
  const id = useParams().tournament ?? "";
  const vault = useSearchParams()[0].get("vault") ?? "";
  const fetchedAt = useRef(Date.now());
  const standings = useQuery({ queryKey: ["spectate", "standings", id], queryFn: () => fetchStandings(id), enabled: on && !!id });
  const snap = useQuery({
    queryKey: ["spectate", vault],
    queryFn: async () => {
      const s = await fetchSnapshot(vault);
      fetchedAt.current = Date.now();
      return s;
    },
    enabled: on && !!vault,
    refetchInterval: SPECTATE_LIMITS.pollMs,
  });
  if (!on)
    return (
      <Page>
        <PageHeader title="Watch a tournament" />
        <EmptyState title="Not available">Watching tournaments isn't turned on yet.</EmptyState>
      </Page>
    );
  return (
    <Page width="wide">
      <PageHeader
        title="Watch a tournament"
        description="Standings, the live vault and the room, no account needed."
        back={{ to: "/live", label: "All vaults" }}
      />
      <div className="sp-layout">
        <div>
          <Section title="Standings">
            {standings.isPending ? (
              <SkeletonGroup label="Loading standings">
                <Skeleton h={160} block />
              </SkeletonGroup>
            ) : standings.isError ? (
              <ErrorState title="Couldn't load the standings" onRetry={() => void standings.refetch()} />
            ) : !standings.data || standings.data.length === 0 ? (
              <EmptyState title="Not available yet">Standings show up here once the tournament has started.</EmptyState>
            ) : (
              <List label="Standings">
                {standings.data.map((s) => (
                  <ListRow key={s.rank} to={s.href ?? undefined} leading={`#${s.rank}`} title={s.name} trailing={`${s.score}`} />
                ))}
              </List>
            )}
          </Section>
          {snap.data && <RoundBlock snap={snap.data} fetchedAt={fetchedAt.current} />}
        </div>
        <aside className="sp-aside" aria-label="Crowd">
          <Crowd room={`tournament:${id}`} />
        </aside>
      </div>
    </Page>
  );
}
