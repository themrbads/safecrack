// Small pieces the four tournament screens share: the flag gate, status and kind badges, a person
// on a row, the signed-in check and the loading skeletons. Everything is built from components/ui.
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Avatar, Badge, Card, Grid, List, Page, PageHeader, Skeleton, SkeletonGroup } from "../../components/ui";
import { currentAccount } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";
import { signInAsPlayer } from "../progression/signin";
import type { PersonCard, TournamentView } from "./api";
import { KIND_LABEL, personName, STATUS } from "./logic";
import "./tournaments.css";

/** Every screen shows the "coming soon" placeholder until the `tournaments` flag is on. */
export function Gate({ children }: { children: ReactNode }) {
  return useFlag("tournaments") ? children : <Placeholder title="Tournaments" what="Tournaments" />;
}

export const signIn = () => signInAsPlayer();

/** The wallet the session cookie names, or null when signed out (shares the cache with communities). */
export function useAccount() {
  return useQuery({ queryKey: ["account"], queryFn: () => currentAccount(), staleTime: 60_000 });
}

export function StatusBadge({ status }: { status: TournamentView["status"] }) {
  const s = STATUS[status];
  return (
    <Badge tone={s.tone} dot={status === "live"}>
      {s.label}
    </Badge>
  );
}

export function KindBadge({ kind }: { kind: TournamentView["kind"] }) {
  return <Badge tone="outline">{KIND_LABEL[kind]}</Badge>;
}

/** A person on a row: avatar, name, a link when the profile is public. Hidden players stay hidden. */
export function Person({ p }: { p: PersonCard }) {
  const name = personName(p);
  return (
    <span className="tn-person">
      <Avatar name={p.hidden ? "Hidden player" : name} size="sm" decorative />
      {p.href && !p.hidden ? <Link to={p.href}>{name}</Link> : <span>{name}</span>}
    </span>
  );
}

/** A screen's frame while its first load is running: the header is real, the body is skeletons. */
export function PageLoading({ back, title }: { back?: { to: string; label: string }; title: string }) {
  return (
    <Page width="wide">
      <PageHeader title={title} back={back} />
      <ListSkeleton />
    </Page>
  );
}

/** Rows the height of the real ones, so nothing jumps when the data arrives. */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <SkeletonGroup label="Loading">
      <List>
        {Array.from({ length: rows }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholder rows
          <li key={i} className="tn-skel-row">
            <Skeleton w={28} h={28} />
            <Skeleton w="40%" h={18} />
            <Skeleton w={56} h={18} />
          </li>
        ))}
      </List>
    </SkeletonGroup>
  );
}

/** Cards the height of the real tournament cards. */
export function CardsSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <SkeletonGroup label="Loading tournaments">
      <Grid min={300}>
        {Array.from({ length: cards }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholder cards
          <Card key={i}>
            <Skeleton w="50%" h={18} />
            <Skeleton w="80%" h={22} />
            <Skeleton w="35%" h={16} />
          </Card>
        ))}
      </Grid>
    </SkeletonGroup>
  );
}
