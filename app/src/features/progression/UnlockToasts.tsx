import { useEffect, useState } from "react";
import { Link } from "react-router";
import { readJson, writeJson } from "../../lib/storage";
import { useOwner } from "../../state/wallet";
import { Dial } from "./Dial";
import { useProgress } from "./hooks";
import { type Seen, seenKey, type Unlock, unlocksSince } from "./logic";
import "./progression.css";

const SHOW_MS = 6000;

/** New badges and levels, one at a time, each for a few seconds. */
export function UnlockToasts() {
  const owner = useOwner();
  const { data } = useProgress(owner);
  const [queue, setQueue] = useState<Unlock[]>([]);

  useEffect(() => {
    if (!data || data.wallet !== owner) return;
    const key = seenKey(owner);
    const { seen, unlocks } = unlocksSince(readJson<Seen | null>(key, null), data);
    writeJson(key, seen);
    if (unlocks.length) setQueue((q) => [...q, ...unlocks.filter((u) => !q.some((x) => x.key === u.key))]);
  }, [data, owner]);

  const current = queue[0];
  useEffect(() => {
    if (!current) return;
    const id = setTimeout(() => setQueue((q) => q.slice(1)), SHOW_MS);
    return () => clearTimeout(id);
  }, [current]);

  return (
    <div className="toast-slot unlock-slot" role="status">
      {current && (
        <div key={current.key} className={`toast unlock-toast${current.tier ? ` tier-${current.tier}` : ""}`}>
          <Dial />
          <span>
            <strong>{current.kind === "level" ? current.title : `New badge: ${current.title}`}</strong>
            <span className="unlock-detail">{current.detail}</span>
          </span>
          <Link to="/quests" className="btn-link" onClick={() => setQueue((q) => q.slice(1))}>
            See
          </Link>
        </div>
      )}
    </div>
  );
}
