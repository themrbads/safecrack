import { useEffect, useRef, useState } from "react";
import { plural } from "../../lib/format";
import { MILESTONES } from "../../lib/game";
import type { Round } from "../../lib/types";

/** Spoken countdown for screen readers: a few fixed points, not every second. */
export function useMilestones(round: Round | undefined, now: number) {
  const [msg, setMsg] = useState("");
  const said = useRef<Record<string, boolean>>({});
  const left = round ? Math.floor(round.lock - now) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: speaks on the second and round changing only
  useEffect(() => {
    if (left == null || !round) return;
    const hit = MILESTONES.find((m) => left <= m && left > m - 5);
    const key = `${round.id}:${hit}`;
    if (hit && !said.current[key]) {
      said.current[key] = true;
      setMsg(hit >= 60 ? `Vault #${round.id} closes in ${plural(hit / 60, "minute")}.` : `Vault #${round.id} closes in ${hit} seconds.`);
    }
  }, [left, round?.id]);
  return msg;
}
