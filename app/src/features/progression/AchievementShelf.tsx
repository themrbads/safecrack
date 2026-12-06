// Badges a wallet has earned, then the next few to aim for. Profiles import this as-is:
// <AchievementShelf wallet={address} />. Earned badges link to the settle transaction that proves them.

import type { Tier } from "@safecrack/shared/progression";
import { explorer } from "../../lib/format";
import { useAchievements } from "./hooks";
import { badgeName } from "./logic";
import "./progression.css";

const TIER: Record<Tier, string> = { bronze: "Bronze", silver: "Silver", gold: "Gold" };

export function AchievementShelf({ wallet, upcoming = 6 }: { wallet: string; upcoming?: number }) {
  const { data, isLoading } = useAchievements(wallet);
  if (isLoading) return <p className="fine">Loading badges…</p>;
  if (!data) return null;
  const earned = new Map(data.earned.map((e) => [e.id, e]));
  const got = data.earned;
  // One next step per ladder: the lowest unearned tier of each group.
  const groups = new Set<string>();
  const next = data.catalog.filter((a) => {
    if (earned.has(a.id) || groups.has(a.group)) return false;
    groups.add(a.group);
    return true;
  });
  return (
    <div className="shelf">
      {got.length === 0 && <p className="fine">No badges yet. They come from playing: runs of good rounds, days played, sharp calls.</p>}
      <ul className="shelf-list" aria-label="Badges earned">
        {got.map((e) => {
          const def = data.catalog.find((a) => a.id === e.id);
          const proof = e.evidence[e.evidence.length - 1];
          return (
            <li key={e.id} className={`p-badge tier-${e.tier}`}>
              <span className="p-badge-medal" aria-hidden="true" />
              <span className="p-badge-text">
                <span className="p-badge-name">{badgeName(e.id)}</span>
                <span className="p-badge-desc">
                  {TIER[e.tier]} · {new Date(e.earnedAt * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                  {proof && (
                    <>
                      {" · "}
                      <a href={explorer(proof, "tx")} target="_blank" rel="noreferrer">
                        proof
                      </a>
                    </>
                  )}
                </span>
                {def && <span className="visually-hidden">{def.description}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {upcoming > 0 && next.length > 0 && (
        <>
          <h4 className="shelf-sub">Next to aim for</h4>
          <ul className="shelf-list" aria-label="Badges not earned yet">
            {next.slice(0, upcoming).map((a) => (
              <li key={a.id} className={`p-badge p-badge-locked tier-${a.tier}`}>
                <span className="p-badge-medal" aria-hidden="true" />
                <span className="p-badge-text">
                  <span className="p-badge-name">{badgeName(a.id)}</span>
                  <span className="p-badge-desc">{a.description}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
