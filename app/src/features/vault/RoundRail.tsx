import { Chip } from "../../components/Chip";
import { mmss, usdc } from "../../lib/format";
import { LAST_CALL, roundStatus } from "../../lib/game";
import type { GameState, Round } from "../../lib/types";

/** Every vault in flight, one row each, with its status and a labelled timer. */
export function RoundRail({ s, now }: { s: GameState; now: number }) {
  const rows: { r: Round; timer: [string, string] }[] = [
    ...s.taking.map((r) => ({ r, timer: (now >= r.lock ? ["Locking", ""] : ["Closes in", mmss(r.lock - now)]) as [string, string] })),
    ...(s.running
      ? [{ r: s.running, timer: (now >= s.running.end ? ["Settling", ""] : ["Settles in", mmss(s.running.end - now)]) as [string, string] }]
      : []),
    ...(s.recent[0]
      ? [{ r: s.recent[0], timer: (s.recent[0].state === 2 ? ["Refunded", ""] : ["Pot", usdc(s.recent[0].pot)]) as [string, string] }]
      : []),
  ];
  return (
    <ul className="rounds" aria-label="Vaults">
      {rows.map(({ r, timer: [label, value] }) => {
        const st = roundStatus(r, s, now);
        const last = st.kind === "open" && r.id === s.taking[0]?.id && r.lock - now < LAST_CALL;
        return (
          <li key={r.id} className={`round round-${st.kind}`}>
            <span className="round-id num">#{r.id}</span>
            <Chip status={st} />
            <span className={`round-timer ${last ? "is-last" : ""}`}>
              <span className="round-tl">{label}</span>
              {value && <b className="num">{value}</b>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
