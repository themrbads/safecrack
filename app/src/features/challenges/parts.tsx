// Small pieces the duel screens share: who a side is, a status badge, a row of five calls, and the
// lock countdown. Built from components/ui and tokens only.
import type { ChallengeSide, ChallengeStatus } from "@safecrack/shared/challenges";
import { cardName, type ProfileCard } from "@safecrack/shared";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Badge } from "../../components/ui";
import { bit, FIVE } from "../../lib/game";
import { mmss } from "../../lib/format";
import { Avatar } from "../profiles/Avatar";

export const STATUS: Record<ChallengeStatus, { label: string; tone: "neutral" | "ink" | "outline" | "hit" | "signal" | "danger" }> = {
  invited: { label: "Waiting for a reply", tone: "signal" },
  accepted: { label: "Accepted", tone: "ink" },
  linked: { label: "Both linked", tone: "ink" },
  settled: { label: "Settled", tone: "hit" },
  cancelled: { label: "Cancelled", tone: "outline" },
  expired: { label: "Expired", tone: "outline" },
  declined: { label: "Declined", tone: "outline" },
  blocked: { label: "Not available", tone: "outline" },
};

export const StatusBadge = ({ status }: { status: ChallengeStatus }) => (
  <Badge tone={STATUS[status].tone} dot={status === "invited"}>
    {STATUS[status].label}
  </Badge>
);

/** A person: avatar and name, linked to the profile when it is public. A missing card is an open seat. */
export function Who({ card, open = "Anyone", size = 40 }: { card: ProfileCard | null; open?: string; size?: number }) {
  if (!card)
    return (
      <span className="duel-who">
        <Avatar id="ring-0" size={size} />
        <span className="duel-who-name">{open}</span>
      </span>
    );
  const name = cardName(card);
  const inner = (
    <>
      <Avatar id={card.avatar} size={size} />
      <span className="duel-who-name">{name}</span>
    </>
  );
  return card.href ? (
    <Link className="duel-who" to={card.href}>
      {inner}
    </Link>
  ) : (
    <span className="duel-who">{inner}</span>
  );
}

/** Five calls as YES (filled) or NO (outlined), written out. With a result mask, right calls say so. */
export function Picks({ picks, mask, labels }: { picks: number | null; mask?: number | null; labels?: string[] }) {
  if (picks === null) return <p className="duel-hint">Not linked yet</p>;
  return (
    <ol className="duel-picks">
      {FIVE.map((i) => {
        const yes = bit(picks, i) === 1;
        const right = mask === null || mask === undefined ? null : bit(mask, i) === bit(picks, i);
        return (
          <li key={i} data-yes={yes ? "" : undefined} data-right={right === null ? undefined : right ? "yes" : "no"}>
            <span className="duel-pick-label">{labels?.[i] ?? `Call ${i + 1}`}</span>
            <span className="duel-pick-value">
              {yes ? "YES" : "NO"}
              {right !== null && <span className="duel-pick-mark">{right ? " · right" : " · wrong"}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Time to lock, ticking each second; "Locked" afterwards. */
export function Lock({ lockTs }: { lockTs: number | null }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  if (lockTs === null) return <span>Lock time unknown</span>;
  const left = lockTs - now;
  return <span className="num">{left > 0 ? `Locks in ${mmss(left)}` : "Locked"}</span>;
}

export const sideName = (s: ChallengeSide | null, open = "Anyone") => (s?.card ? cardName(s.card) : open);
export const stakeText = (n: number) => `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} play-USDC`;
