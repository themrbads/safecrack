// One analytics_daily row and the diff between what is stored and what a pass computed. A zero
// is never stored (a missing row reads as 0), and only changed rows are written, so a second
// pass over the same data writes nothing.
export interface Row {
  day: string;
  metric: string;
  dim: string;
  value: number;
}

export const rowKey = (r: Pick<Row, "day" | "metric" | "dim">) =>
  `${r.day}\u0000${r.metric}\u0000${r.dim}`;

/** Adds `value` to the row for (day, metric, dim), creating it when missing. Zero and NaN are skipped. */
export function addRow(
  rows: Map<string, Row>,
  day: string,
  metric: string,
  dim: string,
  value: number,
) {
  if (!Number.isFinite(value) || value === 0) return;
  const k = rowKey({ day, metric, dim });
  const old = rows.get(k);
  if (old) old.value += value;
  else rows.set(k, { day, metric, dim, value });
}

export function diffRows(existing: readonly Row[], next: ReadonlyMap<string, Row>) {
  const have = new Map(existing.map((r) => [rowKey(r), r]));
  const upserts: Row[] = [];
  const deletes: Row[] = [];
  for (const [k, r] of next) {
    if (have.get(k)?.value !== r.value) upserts.push(r);
  }
  for (const [k, r] of have) if (!next.has(k)) deletes.push(r);
  return { upserts, deletes };
}
