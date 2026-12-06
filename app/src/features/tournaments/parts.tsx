// Small pieces the four tournament screens share: the flag gate, status chip, person cell,
// the signed-in check and the loading and error lines.
import { useQuery } from "@tanstack/react-query";
import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router";
import { currentAccount } from "../../lib/auth";
import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";
import { signInAsPlayer } from "../progression/signin";
import type { PersonCard, TournamentView } from "./api";
import { avatarHue, KIND_LABEL, personName, STATUS } from "./logic";
import "../leaderboards/leaderboards.css";
import "../modes/modes.css";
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

export function StatusChip({ status }: { status: TournamentView["status"] }) {
  return <span className={STATUS[status].chip}>{STATUS[status].label}</span>;
}

export function KindBadge({ kind }: { kind: TournamentView["kind"] }) {
  return <span className="badge">{KIND_LABEL[kind]}</span>;
}

/** A person on a row: initial avatar, name, link when the profile is public. */
export function Person({ p }: { p: PersonCard }) {
  const name = personName(p);
  const hue = { "--h": avatarHue(p.avatar) } as CSSProperties;
  return (
    <span className="tn-person">
      <span className="tn-avatar" style={hue} aria-hidden="true">
        {p.hidden ? "?" : (name.replace("@", "")[0] ?? "?").toUpperCase()}
      </span>
      {p.href && !p.hidden ? <Link to={p.href}>{name}</Link> : <span>{name}</span>}
    </span>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p className="fine" role="status">
      Loading {what}…
    </p>
  );
}

export function LoadError({ what, error, retry }: { what: string; error: Error; retry?: () => void }) {
  return (
    <div className="note bad" role="alert">
      Couldn't load {what}: {error.message}{" "}
      {retry && (
        <button type="button" className="btn-link" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Back({ to, children }: { to: string; children: ReactNode }) {
  return (
    <p className="tn-back">
      <Link to={to}>← {children}</Link>
    </p>
  );
}
