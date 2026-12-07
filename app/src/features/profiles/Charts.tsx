// Small inline charts for profile stats: no chart library. One series each, so no legend; the
// heading names it. Every mark has a hover title, and each chart has a table for screen readers.

import type { Point, Tally } from "./api";

const W = 320;
const H = 120;
const PAD = { l: 28, r: 8, t: 8, b: 18 };

/** Accuracy (0..100) or counts over time. Gaps where a day or week had no calls. */
export function LineChart({ points, label, percent }: { points: Point[]; label: string; percent?: boolean }) {
  const values = points.map((p) => p.value);
  const top = percent ? 100 : Math.max(1, ...values.map((v) => v ?? 0));
  const x = (i: number) => PAD.l + (points.length < 2 ? 0 : (i / (points.length - 1)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b);
  // Split into runs of non-null values so a gap isn't drawn as a line.
  const runs: string[] = [];
  let run = "";
  values.forEach((v, i) => {
    if (v == null) {
      if (run) runs.push(run);
      run = "";
    } else run += `${run ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
  });
  if (run) runs.push(run);
  const shown = points.filter((p) => p.value != null);
  const last = [...points.keys()].reverse().find((i) => values[i] != null);
  const fmt = (v: number) => (percent ? `${v}%` : String(v));
  const step = (W - PAD.l - PAD.r) / Math.max(1, points.length - 1);

  return (
    <figure className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${label}: ${shown.length ? shown.map((p) => `${p.t} ${fmt(p.value ?? 0)}`).join(", ") : "no data yet"}`}
      >
        {[0, top / 2, top].map((g) => (
          <g key={g}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(g)} y2={y(g)} className="chart-grid" />
            <text x={PAD.l - 4} y={y(g) + 3} className="chart-axis" textAnchor="end">
              {fmt(Math.round(g))}
            </text>
          </g>
        ))}
        {points.length > 0 && (
          <>
            <text x={PAD.l} y={H - 4} className="chart-axis">
              {points[0]?.t.slice(5)}
            </text>
            <text x={W - PAD.r} y={H - 4} className="chart-axis" textAnchor="end">
              {points[points.length - 1]?.t.slice(5)}
            </text>
          </>
        )}
        {runs.map((d) => (
          <path key={d} d={d} className="chart-line" />
        ))}
        {values.map((v, i) =>
          v == null ? null : (
            // biome-ignore lint/suspicious/noArrayIndexKey: points are positional
            <g key={i} className="chart-pt">
              <rect x={x(i) - step / 2} y={PAD.t} width={Math.max(step, 6)} height={H - PAD.t - PAD.b} className="chart-hit">
                <title>{`${points[i]?.t}: ${fmt(v)} (${points[i]?.correct} of ${points[i]?.calls} calls right)`}</title>
              </rect>
              <circle cx={x(i)} cy={y(v)} r={i === last ? 4 : 2.5} className="chart-dot" />
            </g>
          ),
        )}
      </svg>
      {shown.length === 0 && <figcaption className="fine">Nothing to chart yet.</figcaption>}
      <table className="visually-hidden">
        <caption>{label}</caption>
        <tbody>
          {shown.map((p) => (
            <tr key={p.t}>
              <th scope="row">{p.t}</th>
              <td>{fmt(p.value ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

/** Accuracy per group as horizontal bars, with the count beside each so small samples show. */
export function Bars({ rows }: { rows: { label: string; tally: Tally }[] }) {
  return (
    <ul className="bars">
      {rows.map(({ label, tally }) => (
        <li key={label} title={`${label}: ${tally.correct} of ${tally.total} calls right`}>
          <span className="bar-label">{label}</span>
          <span className="bar-track">
            <span className="bar-fill" style={{ width: `${tally.pct ?? 0}%` }} />
          </span>
          <span className="bar-value num">
            {tally.pct == null ? "–" : `${tally.pct}%`}{" "}
            <span className="fine">{tally.total ? `${tally.correct}/${tally.total}` : "no calls"}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Calls by hour of the day (UTC) as 24 small columns, height = number of calls. */
export function HourStrip({ hours }: { hours: Tally[] }) {
  const most = Math.max(1, ...hours.map((h) => h.total));
  return (
    <div className="hours" role="img" aria-label={`Calls by hour (UTC): ${hours.map((h, i) => `${i}:00 ${h.total}`).join(", ")}`}>
      {hours.map((h, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: 24 fixed hours
          key={i}
          className="hour"
          style={{ height: `${Math.max(4, (h.total / most) * 100)}%`, opacity: h.total ? 1 : 0.25 }}
          title={`${String(i).padStart(2, "0")}:00 UTC: ${h.total} calls${h.pct == null ? "" : `, ${h.pct}% right`}`}
        />
      ))}
    </div>
  );
}
