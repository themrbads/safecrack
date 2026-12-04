import type { Status } from "../lib/game";

export function Chip({ status }: { status: Status }) {
  return (
    <span className={`chip chip-${status.kind}`}>
      {status.text}
      {status.carried && <span className="chip-mod">Carried over</span>}
    </span>
  );
}
