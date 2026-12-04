// Small inline-SVG and CSS charts for insights (no chart library).

import type { CSSProperties } from "react";
import type { CurvePoint, Majority } from "./api";

/** Yes and no shares of one call as a two-tone bar, with the numbers beside it. */
export function SplitBar({ yesPct, majority, label }: { yesPct: number | null; majority?: Majority; label: string }) {
  if (yesPct === null) return <span className="fine">No tickets</span>;
  return (
    <span
      className="ins-split"
      role="img"
      aria-label={`${label}: yes ${yesPct}%, no ${100 - yesPct}%${majority === "tie" ? ", a tie" : ""}`}
    >
      <span className="ins-split-bar" style={{ "--yes": `${yesPct}%` } as CSSProperties} aria-hidden="true" />
      <span className="num ins-split-n" aria-hidden="true">
        Y {yesPct}% · N {100 - yesPct}%{majority === "tie" ? " · tie" : ""}
      </span>
    </span>
  );
}

/** Majority accuracy per day, 0 to 100%. */
export function Sparkline({ points, label }: { points: (number | null)[]; label: string }) {
  const w = 240;
  const h = 48;
  const known = points.map((p, i) => [i, p] as const).filter((x): x is readonly [number, number] => x[1] !== null);
  if (known.length < 2) return <p className="fine">Not enough settled vaults for a line yet.</p>;
  const x = (i: number) => (points.length === 1 ? w / 2 : (i / (points.length - 1)) * (w - 4) + 2);
  const y = (v: number) => h - 2 - (v / 100) * (h - 4);
  const d = known.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = known[known.length - 1] as readonly [number, number];
  return (
    <svg className="ins-spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} preserveAspectRatio="none">
      <line x1="0" x2={w} y1={y(50)} y2={y(50)} className="ins-mid" />
      <path d={d} className="ins-line" />
      <circle cx={x(last[0])} cy={y(last[1])} r="2.5" className="ins-dot" />
    </svg>
  );
}

/** Yes share of each call as tickets came in, up to the lock (x: minutes before lock). */
export function SentimentCurve({ curve, labels }: { curve: CurvePoint[]; labels: string[] }) {
  const w = 320;
  const h = 120;
  if (curve.length === 0) return <p className="fine">No tickets came in before the lock.</p>;
  const span = Math.max(30, ...curve.map((p) => p.minutesBefore + 2));
  const x = (m: number) => w - 4 - (m / span) * (w - 8);
  const y = (v: number) => h - 4 - (v / 100) * (h - 8);
  return (
    <figure className="ins-curve">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Yes share of each call over the last ${span} minutes before lock`}>
        <line x1="0" x2={w} y1={y(50)} y2={y(50)} className="ins-mid" />
        <line x1={x(0)} x2={x(0)} y1="0" y2={h} className="ins-lock" />
        {labels.map((_, leg) => {
          const pts = curve.filter((p) => p.yesPct[leg] != null);
          if (!pts.length) return null;
          // A step line: a bucket's share holds from its end until the next bucket's end (or the lock).
          const d = pts
            .map((p, k) => {
              const v = y(p.yesPct[leg] as number).toFixed(1);
              const from = x(p.minutesBefore).toFixed(1);
              const to = x(pts[k + 1]?.minutesBefore ?? 0).toFixed(1);
              return `${k ? "L" : "M"}${from},${v} L${to},${v}`;
            })
            .join(" ");
          // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
          return <path key={leg} d={d} className={`ins-leg ins-leg-${leg}`} />;
        })}
      </svg>
      <figcaption className="fine">
        <span className="ins-keys">
          {labels.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
            <span key={i} className={`ins-key ins-leg-${i}`}>
              {i + 1}. {l}
            </span>
          ))}
        </span>
        Left is {span} minutes before lock, right is the lock. The middle line is 50/50.
      </figcaption>
    </figure>
  );
}
