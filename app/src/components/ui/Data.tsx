import type { ReactNode } from "react";
import "./data.css";
import { cx, vars } from "./cx";

export interface DataColumn<T> {
  key: string;
  label: string;
  /** Numbers read best right-aligned. */
  align?: "start" | "end";
  render: (row: T) => ReactNode;
}

/**
 * A table of numbers. It scrolls sideways inside its own box on a phone (the page never does) and the box
 * can be reached and scrolled with the keyboard. `caption` names the table for screen readers.
 */
export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  className,
}: {
  caption: string;
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard
    <section className={cx("ui-data-scroll", className)} aria-label={caption} tabIndex={0}>
      <table className="table ui-data">
        <caption className="ui-data-caption">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.align === "end" ? "r" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c, i) =>
                i === 0 ? (
                  <th key={c.key} scope="row">
                    {c.render(row)}
                  </th>
                ) : (
                  <td key={c.key} className={cx("num", c.align === "end" && "r")}>
                    {c.render(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * One value against a limit, as a bar with the number written out beside it (never colour alone).
 * `value` and `max` are in the same unit; `text` is what is read out ("3,200 of 10,000"). For a budget, pass
 * `warnAt` (0 to 1): past it the bar is hatched, so the warning never rests on colour.
 */
export function Meter({
  label,
  value,
  max,
  text,
  warnAt,
}: {
  label: string;
  value: number;
  max: number;
  text: ReactNode;
  warnAt?: number;
}) {
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className="ui-meter" data-high={warnAt !== undefined && share >= warnAt ? "" : undefined}>
      <span className="ui-meter-label">{label}</span>
      <span className="ui-meter-bar" aria-hidden="true">
        <span className="ui-meter-fill" style={vars({ "--share": `${(share * 100).toFixed(1)}%` })} />
      </span>
      <span className="ui-meter-text num">{text}</span>
    </div>
  );
}
