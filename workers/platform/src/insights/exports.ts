// Owned by workstream: insights. Dataset exports (roadmap 6.4, F6.4.08). Format, limits and
// licence: docs/adr/0008-insights-exports.md. Exports are the expensive path, so:
// - a date range is required and a request returns at most EXPORT_MAX_ROWS rows;
// - rows are read 500 at a time by keyset (lock_ts, round) and streamed, so CPU and memory stay
//   flat however big the page;
// - pages of ranges that can't change any more are kept in export_cache (one row read to serve).
import { LEGS } from "@safecrack/shared";
import { pattern, signedMoveBps } from "./crowd";
import { STATES, majorityOf } from "./history";

export const EXPORT_MAX_ROWS = 5000;
export const EXPORT_CHUNK = 500;
/** A range that ended this long ago is settled for good; its pages are cached and immutable. */
export const FINAL_AFTER_SECS = 2 * 3600;
/** Biggest body kept in export_cache (D1 rows top out at 2 MB). */
const CACHE_MAX_BYTES = 1_500_000;
export const DATA_LICENSE = "CC0-1.0";
export const LICENSE_URL = "https://creativecommons.org/publicdomain/zero/1.0/";
export const DATA_NOTE =
  "Public Solana devnet data (Safecrack program 67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n) as indexed by Safecrack. Dedicated to the public domain under CC0 1.0. Prices are Pyth values as recorded in the vault accounts (see pyth.network for the source data). Crowd numbers are display data; payouts are decided only on chain.";

export const DATASETS = ["rounds", "crowd", "prices"] as const;
export type Dataset = (typeof DATASETS)[number];
/** `jsonl` (one object per line, no envelope) is used by the public API's datasets. */
export type Format = "csv" | "json" | "jsonl";

type Cell = string | number | boolean | null;
interface Column {
  name: string;
  type: "integer" | "string" | "boolean" | "number";
  description: string;
}

const legColumns = (): Column[] =>
  Array.from({ length: LEGS }, (_, i) => [
    {
      name: `call${i + 1}_yes`,
      type: "integer",
      description: `Tickets that said yes on call ${i + 1}`,
    },
    {
      name: `call${i + 1}_no`,
      type: "integer",
      description: `Tickets that said no on call ${i + 1}`,
    },
    {
      name: `call${i + 1}_majority`,
      type: "string",
      description: "yes, no, tie (exactly 50/50) or empty (no tickets)",
    },
    {
      name: `call${i + 1}_consensus`,
      type: "boolean",
      description: "70% or more of tickets agreed",
    },
    {
      name: `call${i + 1}_result`,
      type: "string",
      description: "yes or no once the vault settled, else empty",
    },
  ]).flat() as Column[];

const KEY_COLUMNS: Column[] = [
  {
    name: "lock_ts",
    type: "integer",
    description: "Vault lock time, unix seconds (UTC). Sort key, part 1.",
  },
  {
    name: "round",
    type: "string",
    description: "Round account address (base58). Sort key, part 2.",
  },
  { name: "round_id", type: "integer", description: "Round number within its pool" },
];

export const COLUMNS: Record<Dataset, Column[]> = {
  rounds: [
    ...KEY_COLUMNS,
    { name: "pool", type: "string", description: "Pool account address" },
    { name: "mode", type: "string", description: "Vault type (classic)" },
    { name: "state", type: "string", description: "open, settled or void" },
    { name: "tickets", type: "integer", description: "Tickets entered" },
    {
      name: "pot",
      type: "integer",
      description: "Pot at settle in play-USDC base units (6 decimals)",
    },
    { name: "winners", type: "integer", description: "Tickets paid" },
    {
      name: "paid_score",
      type: "integer",
      description: "Score that was paid (5 = all five), 255 = nobody",
    },
    {
      name: "result",
      type: "string",
      description: "Outcome of the five calls, call 1 first: Y yes, N no",
    },
    {
      name: "majority_right",
      type: "integer",
      description: "Calls the majority got right (ties excluded)",
    },
    { name: "crowd_wrong", type: "boolean", description: "The majority missed at least one call" },
    {
      name: "market",
      type: "string",
      description: "calm, normal or wild price action between lock and end",
    },
  ],
  crowd: [
    ...KEY_COLUMNS,
    { name: "tickets", type: "integer", description: "Tickets entered" },
    ...legColumns(),
  ],
  prices: [...KEY_COLUMNS, ...feedColumns()],
};

function feedColumns(): Column[] {
  return ["SOL", "BTC"].flatMap((a) => [
    {
      name: `${a.toLowerCase()}_start`,
      type: "number",
      description: `${a}/USD Pyth price at lock`,
    },
    {
      name: `${a.toLowerCase()}_end`,
      type: "number",
      description: `${a}/USD Pyth price at the end`,
    },
    {
      name: `${a.toLowerCase()}_move_bps`,
      type: "integer",
      description: `${a} move from lock to end in basis points (signed)`,
    },
  ]) as Column[];
}

export const TICKET_COLUMNS: Column[] = [
  { name: "entry_at", type: "integer", description: "Block time of the entry, unix seconds" },
  { name: "ticket", type: "string", description: "Ticket account address" },
  { name: "round", type: "string", description: "Round account address" },
  { name: "round_id", type: "integer", description: "Round number" },
  { name: "picks", type: "string", description: "Your five calls, call 1 first: Y yes, N no" },
  { name: "result", type: "string", description: "Outcome once settled, else empty" },
  { name: "score", type: "integer", description: "Calls right (0-5) once settled" },
  { name: "outcome", type: "string", description: "won, lost or refunded once known" },
  { name: "payout", type: "integer", description: "Paid to you, play-USDC base units" },
  { name: "poster", type: "string", description: "Wallet this ticket tailed, if any" },
  { name: "entry_sig", type: "string", description: "Entry transaction signature" },
];

export function schemaDocument() {
  return {
    license: DATA_LICENSE,
    licenseUrl: LICENSE_URL,
    note: DATA_NOTE,
    limits: {
      maxRows: EXPORT_MAX_ROWS,
      dateRange: "from and to are required: YYYY-MM-DD (UTC) or unix seconds; to is exclusive",
      paging:
        "Rows are sorted by lock_ts then round. When a page is full, pass cursor=<lock_ts>:<round> of its last row to get the next one (JSON also returns it as next).",
      reproducibility:
        "Every file says which indexer head (newest transaction signature applied) it was built at: X-Indexer-Cursor header, meta.indexerCursor in JSON, and the CSV file name.",
    },
    datasets: {
      rounds: { path: "/api/v1/exports/rounds.{csv,json}", columns: COLUMNS.rounds },
      crowd: { path: "/api/v1/exports/crowd.{csv,json}", columns: COLUMNS.crowd },
      prices: { path: "/api/v1/exports/prices.{csv,json}", columns: COLUMNS.prices },
      myTickets: {
        path: "/api/v1/exports/me/tickets.{csv,json}",
        auth: "session cookie (Sign In With Solana)",
        columns: TICKET_COLUMNS,
      },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Encoding

/** One CSV field (RFC 4180): quote when needed, and stop spreadsheets reading text as a formula. */
export function csvField(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLine = (cells: readonly Cell[]) => `${cells.map(csvField).join(",")}\r\n`;

/** "lockTs:address" (readable on purpose: it is the last row's two key columns). */
export function parseExportCursor(raw: string | undefined): [number, string] | undefined | null {
  if (!raw) return undefined;
  const m = /^(\d{1,12}):([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(raw);
  return m ? [Number(m[1]), m[2] as string] : null;
}

// ---------------------------------------------------------------------------------------------
// Reading rows

interface ExportRow {
  round: string;
  pool: string;
  round_id: number | null;
  mode: string;
  state: number;
  lock_ts: number;
  tickets: number;
  yes: string;
  majority_mask: number;
  decided_mask: number;
  consensus_mask: number;
  result_mask: number | null;
  majority_right: number | null;
  crowd_wrong: number | null;
  market: string | null;
  pot: number | null;
  winners: number | null;
  paid_score: number | null;
}

export interface ExportQuery {
  dataset: Dataset;
  from: number;
  to: number;
  limit: number;
  cursor?: [number, string];
}

async function readChunk(
  db: D1Database,
  q: ExportQuery,
  after: [number, string] | undefined,
  n: number,
): Promise<ExportRow[]> {
  const params: (string | number)[] = [q.from, q.to];
  let where = "c.lock_ts >= ? AND c.lock_ts < ?";
  if (after) {
    where += " AND (c.lock_ts > ? OR (c.lock_ts = ? AND c.round > ?))";
    params.push(after[0], after[0], after[1]);
  }
  const join =
    q.dataset === "rounds"
      ? ", r.pot, r.winners, r.paid_score FROM round_crowd c LEFT JOIN rounds r ON r.address = c.round"
      : ", NULL AS pot, NULL AS winners, NULL AS paid_score FROM round_crowd c";
  return (
    await db
      .prepare(
        `SELECT c.round, c.pool, c.round_id, c.mode, c.state, c.lock_ts, c.tickets, c.yes,
                c.majority_mask, c.decided_mask, c.consensus_mask, c.result_mask, c.majority_right,
                c.crowd_wrong, c.market ${join}
         WHERE ${where} ORDER BY c.lock_ts, c.round LIMIT ?`,
      )
      .bind(...params, n)
      .all<ExportRow>()
  ).results;
}

type Price = { round: string; phase: number; feed: number; price: string; expo: number };

/** Prices for the rounds of one chunk: one query over the chunk's lock range. */
async function pricesFor(db: D1Database, rows: ExportRow[]): Promise<Map<string, Price[]>> {
  const by = new Map<string, Price[]>();
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last) return by;
  const res = await db
    .prepare(
      `SELECT p.round, p.phase, p.feed, p.price, p.expo FROM round_crowd c
       JOIN price_snapshots p ON p.round = c.round
       WHERE c.lock_ts >= ? AND c.lock_ts <= ?`,
    )
    .bind(first.lock_ts, last.lock_ts)
    .all<Price>();
  for (const p of res.results) by.set(p.round, [...(by.get(p.round) ?? []), p]);
  return by;
}

const bit = (m: number, i: number) => ((m >> i) & 1) === 1;

function cellsOf(dataset: Dataset, r: ExportRow, prices?: Price[]): Cell[] {
  const key: Cell[] = [r.lock_ts, r.round, r.round_id];
  if (dataset === "rounds") {
    return [
      ...key,
      r.pool,
      r.mode,
      STATES[r.state] ?? "open",
      r.tickets,
      r.pot,
      r.winners,
      r.paid_score,
      r.result_mask === null ? null : pattern(r.result_mask),
      r.majority_right,
      r.crowd_wrong === null ? null : r.crowd_wrong === 1,
      r.market,
    ];
  }
  if (dataset === "crowd") {
    let yes: number[] = [];
    try {
      yes = JSON.parse(r.yes) as number[];
    } catch {}
    const maj = majorityOf(r);
    const legs: Cell[] = [];
    for (let i = 0; i < LEGS; i++) {
      const y = yes[i] ?? 0;
      legs.push(
        y,
        r.tickets - y,
        maj[i] ?? null,
        bit(r.consensus_mask, i),
        r.result_mask === null ? null : bit(r.result_mask, i) ? "yes" : "no",
      );
    }
    return [...key, r.tickets, ...legs];
  }
  const cells: Cell[] = [...key];
  for (const feed of [0, 1]) {
    const s = prices?.find((p) => p.phase === 0 && p.feed === feed);
    const e = prices?.find((p) => p.phase === 1 && p.feed === feed);
    const value = (p?: Price) => (p ? Number(p.price) * 10 ** p.expo : null);
    cells.push(value(s), value(e), signedMoveBps(s, e));
  }
  return cells;
}

const objectOf = (cols: Column[], cells: Cell[]) =>
  Object.fromEntries(cols.map((c, i) => [c.name, cells[i] ?? null]));

export interface ExportMeta {
  dataset: string;
  from: number;
  to: number;
  indexerCursor: string | null;
  builtAt: number;
}

/**
 * Stream one page. `done` resolves with the body and next cursor once the last byte is out,
 * so the caller can cache it.
 */
export function streamExport(
  db: D1Database,
  q: ExportQuery,
  format: Format,
  meta: ExportMeta,
): {
  body: ReadableStream<Uint8Array>;
  done: Promise<{ text: string; rows: number; next: string | null }>;
} {
  const enc = new TextEncoder();
  const cols = COLUMNS[q.dataset];
  const parts: string[] = [];
  let size = 0;
  let after = q.cursor;
  let sent = 0;
  let started = false;
  let next: string | null = null;
  let finish!: (v: { text: string; rows: number; next: string | null }) => void;
  let fail!: (e: unknown) => void;
  const done = new Promise<{ text: string; rows: number; next: string | null }>((res, rej) => {
    finish = res;
    fail = rej;
  });
  const push = (ctrl: ReadableStreamDefaultController<Uint8Array>, s: string) => {
    if (size <= CACHE_MAX_BYTES) parts.push(s);
    size += s.length;
    ctrl.enqueue(enc.encode(s));
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        if (!started) {
          started = true;
          // jsonl has no header: the first pull reads rows straight away.
          if (format !== "jsonl") {
            push(
              ctrl,
              format === "csv"
                ? csvLine(cols.map((c) => c.name))
                : `{"meta":${JSON.stringify({ ...meta, license: DATA_LICENSE, licenseUrl: LICENSE_URL, note: DATA_NOTE, columns: cols.map((c) => c.name) })},"items":[`,
            );
            return;
          }
        }
        const want = Math.min(EXPORT_CHUNK, q.limit - sent);
        // One extra row tells whether anything follows this chunk (and so whether a full
        // page has a next one); it is read again by the next chunk, 1 row in 500.
        const rows = await readChunk(db, q, after, want + 1);
        const page = rows.slice(0, want);
        const prices = q.dataset === "prices" ? await pricesFor(db, page) : undefined;
        let out = "";
        for (const r of page) {
          const cells = cellsOf(q.dataset, r, prices?.get(r.round));
          out +=
            format === "csv"
              ? csvLine(cells)
              : format === "jsonl"
                ? `${JSON.stringify(objectOf(cols, cells))}\n`
                : `${sent > 0 ? "," : ""}${JSON.stringify(objectOf(cols, cells))}`;
          sent++;
        }
        const last = page[page.length - 1];
        if (last) after = [last.lock_ts, last.round];
        const finished = rows.length <= want || sent >= q.limit;
        if (finished && rows.length > want && last) next = `${last.lock_ts}:${last.round}`;
        if (out) push(ctrl, out);
        if (finished) {
          if (format === "json") push(ctrl, `],"rows":${sent},"next":${JSON.stringify(next)}}`);
          ctrl.close();
          finish({ text: size <= CACHE_MAX_BYTES ? parts.join("") : "", rows: sent, next });
        }
      } catch (err) {
        ctrl.error(err);
        fail(err);
      }
    },
  });
  return { body, done };
}

// ---------------------------------------------------------------------------------------------
// Personal tickets

interface MyTicketRow {
  address: string;
  round: string;
  round_id: number | null;
  picks: number;
  poster: string | null;
  entry_sig: string;
  entry_slot: number;
  entry_at: number | null;
  outcome: string | null;
  payout_owner: number | null;
  has_result: number | null;
  result_mask: number | null;
}

/** Rows per personal ticket export; more come with `cursor` (the `next` of the last page). */
export const MY_TICKETS_PAGE = 500;

/** A wallet's tickets, newest first: one page of MY_TICKETS_PAGE and the cursor after it
 *  (`entry_slot:address` of the last row). One indexed read on tickets_by_owner_time. */
export async function myTickets(
  db: D1Database,
  wallet: string,
  from: number | undefined,
  to: number | undefined,
  after?: [number, string],
): Promise<{ rows: Cell[][]; next: string | null }> {
  const where = ["t.owner = ?", "t.entry_sig IS NOT NULL"];
  const params: (string | number)[] = [wallet];
  if (from !== undefined) {
    where.push("t.entry_at >= ?");
    params.push(from);
  }
  if (to !== undefined) {
    where.push("t.entry_at < ?");
    params.push(to);
  }
  if (after) {
    where.push("(t.entry_slot < ? OR (t.entry_slot = ? AND t.address < ?))");
    params.push(after[0], after[0], after[1]);
  }
  const found = (
    await db
      .prepare(
        `SELECT t.address, t.round, r.round_id, t.picks, t.poster, t.entry_sig, t.entry_slot,
                t.entry_at, t.outcome, t.payout_owner, r.has_result, r.result_mask
         FROM tickets t LEFT JOIN rounds r ON r.address = t.round
         WHERE ${where.join(" AND ")} ORDER BY t.entry_slot DESC, t.address DESC LIMIT ?`,
      )
      .bind(...params, MY_TICKETS_PAGE + 1)
      .all<MyTicketRow>()
  ).results;
  const rows = found.slice(0, MY_TICKETS_PAGE);
  const last = rows[rows.length - 1];
  const next = found.length > MY_TICKETS_PAGE && last ? `${last.entry_slot}:${last.address}` : null;
  return { rows: rows.map(ticketCells), next };
}

function ticketCells(t: MyTicketRow): Cell[] {
  const result = t.has_result && t.result_mask !== null ? t.result_mask : null;
  let score: number | null = null;
  if (result !== null) {
    score = 0;
    for (let i = 0; i < LEGS; i++) if (bit(t.picks, i) === bit(result, i)) score++;
  }
  return [
    t.entry_at,
    t.address,
    t.round,
    t.round_id,
    pattern(t.picks),
    result === null ? null : pattern(result),
    score,
    t.outcome,
    t.payout_owner,
    t.poster,
    t.entry_sig,
  ];
}

export const ticketsCsv = (rows: Cell[][]) =>
  csvLine(TICKET_COLUMNS.map((c) => c.name)) + rows.map(csvLine).join("");

export const ticketsJson = (rows: Cell[][], next: string | null, meta: Record<string, unknown>) =>
  JSON.stringify({
    meta: { ...meta, license: DATA_LICENSE, note: DATA_NOTE },
    items: rows.map((r) => objectOf(TICKET_COLUMNS, r)),
    rows: rows.length,
    next,
  });
