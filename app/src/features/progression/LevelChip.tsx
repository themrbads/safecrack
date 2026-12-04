import { Link } from "react-router";
import { useOwner } from "../../state/wallet";
import { useProgress } from "./hooks";
import "./progression.css";

/** The level and how far through it, in the header. Opens the challenges page. */
export function LevelChip() {
  const owner = useOwner();
  const { data } = useProgress(owner);
  if (!data) return null;
  const { level, xp, next, floor, fraction } = data.level;
  const label = next
    ? `Level ${level}, ${(xp - floor).toLocaleString("en-US")} of ${(next - floor).toLocaleString("en-US")} XP to the next. Challenges`
    : `Level ${level}. Challenges`;
  return (
    <Link to="/quests" className="level-chip" aria-label={label} title={label}>
      <span className="level-chip-n">
        <span className="level-chip-lv">Lv</span>
        <span className="num">{level}</span>
      </span>
      <span className="level-chip-bar" aria-hidden="true">
        <span style={{ transform: `scaleX(${fraction})` }} />
      </span>
    </Link>
  );
}
