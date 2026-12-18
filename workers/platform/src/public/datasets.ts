// Owned by workstream: public-api. GET /api/v1/public/datasets and /datasets/:name.csv|jsonl.
// The same dataset files as the insights exports (ADR 0008, CC0), read with the same streaming
// reader (insights/exports.ts) but under public-API rules: a key, at most 30 days and 2,000 rows
// a request, then `x-next-cursor`. A page is read 500 rows at a time, so one call stays at a
// handful of D1 queries; the body is joined before it is sent so the next cursor can ride in a
// header, and stays under the 1 MB response cap. Rows are per vault, never per player.
import {
  DATASET_MAX_DAYS,
  DATASET_MAX_ROWS,
  zDatasetList,
  zDatasetQuery,
} from "@safecrack/shared/public-verify";
import { SANDBOX_VAULTS } from "@safecrack/shared/public-fixtures";
import { Hono } from "hono";
import {
  COLUMNS,
  DATA_LICENSE,
  DATASETS,
  type Dataset,
  FINAL_AFTER_SECS,
  LICENSE_URL,
  parseExportCursor,
  streamExport,
} from "../insights/exports";
import { ApiException } from "../lib/errors";
import { queryParams } from "../lib/validate";
import { publicRoute } from "./auth";
import { describePublic } from "./describe";
import { sha256Hex } from "./keys";
import { cacheHeaders, MAX_BODY_BYTES, sendJson } from "./respond";
import type { PublicBindings } from "./types";

export const datasets = new Hono<PublicBindings>();

const ROUTE = { scope: "datasets:read", group: "datasets", anonymous: false } as const;
const DAY = 86_400;
const DESCRIPTION: Record<Dataset, string> = {
  rounds: "One row per vault: state, tickets, pot, winners, result and market.",
  crowd: "One row per vault: how many tickets said yes and no on each call, and the majority.",
  prices: "One row per vault: SOL and BTC Pyth prices at lock and at the end.",
};

/** YYYY-MM-DD (UTC midnight) or unix seconds. */
function parseTime(raw: string, name: string): number {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? Math.floor(Date.parse(`${raw}T00:00:00Z`) / 1000)
    : /^\d{1,12}$/.test(raw)
      ? Number(raw)
      : Number.NaN;
  if (!Number.isFinite(t) || t < 0) {
    throw new ApiException("bad_request", `${name} is YYYY-MM-DD or unix seconds`);
  }
  return t;
}

const listBody = () =>
  zDatasetList.parse({
    license: `${DATA_LICENSE} (${LICENSE_URL})`,
    maxDays: DATASET_MAX_DAYS,
    maxRows: DATASET_MAX_ROWS,
    datasets: DATASETS.map((name) => ({
      name,
      description: DESCRIPTION[name],
      path: `/api/v1/public/datasets/${name}.{csv,jsonl}`,
      columns: COLUMNS[name],
    })),
  });

describePublic({
  path: "/datasets",
  summary: "The datasets, their columns and the limits of a request",
  scope: "datasets:read",
  response: zDatasetList,
  example: listBody(),
});
datasets.get("/public/datasets", publicRoute(ROUTE), (c) => sendJson(c, listBody(), "warm"));

const Q = zDatasetQuery;
describePublic({
  path: "/datasets/:file",
  summary: "A dataset as CSV or JSON lines, for a date range, one page at a time",
  description:
    "`file` is `rounds`, `crowd` or `prices` plus `.csv` or `.jsonl`. `from` and `to` are required and at most 30 days apart; a page holds at most 2,000 rows. When more follow, the `x-next-cursor` header holds the `cursor` for the next page. Licensed CC0.",
  ...ROUTE,
  query: Q,
  contentTypes: ["text/csv", "application/x-ndjson"],
  response: zDatasetList.pick({ license: true }),
  example:
    "lock_ts,round,round_id,pool,mode,state,tickets,pot\r\n1700000000,Round111,42,Pool111,classic,settled,12,60000000\r\n",
});

const sampleRow = (name: Dataset, columns: { name: string; type: string }[]) => {
  const v = SANDBOX_VAULTS[1] as (typeof SANDBOX_VAULTS)[number];
  const sol = v.prices[0];
  const known: Record<string, string | number | boolean | null> = {
    lock_ts: v.lockTs ?? 0,
    round: v.address as string,
    round_id: Number(v.roundId),
    pool: v.pool,
    mode: v.mode,
    state: "settled",
    tickets: v.tickets,
    pot: Number(v.pot),
    winners: v.winners,
    paid_score: 5,
    result: v.result,
    majority_right: 4,
    crowd_wrong: true,
    market: "normal",
    sol_start: sol?.start?.value ?? null,
    sol_end: sol?.end?.value ?? null,
    sol_move_bps: sol?.moveBps ?? null,
    btc_start: v.prices[1]?.start?.value ?? null,
    btc_end: v.prices[1]?.end?.value ?? null,
    btc_move_bps: v.prices[1]?.moveBps ?? null,
  };
  return Object.fromEntries(
    columns.map((c) => [
      c.name,
      c.name in known ? known[c.name] : c.type === "integer" ? (name === "crowd" ? 10 : 0) : null,
    ]),
  );
};

datasets.get(
  "/public/datasets/:file{(rounds|crowd|prices)\\.(csv|jsonl)}",
  publicRoute(ROUTE),
  queryParams(Q),
  async (c) => {
    const [name, ext] = c.req.param("file").split(".") as [Dataset, "csv" | "jsonl"];
    const q = c.req.valid("query");
    const from = parseTime(q.from, "from");
    const to = parseTime(q.to, "to");
    if (to <= from) throw new ApiException("bad_request", "to must be after from");
    if (to - from > DATASET_MAX_DAYS * DAY) {
      throw new ApiException("bad_request", `At most ${DATASET_MAX_DAYS} days per request`, {
        maxDays: DATASET_MAX_DAYS,
      });
    }
    const cursor = parseExportCursor(q.cursor);
    if (cursor === null) throw new ApiException("bad_request", "cursor is <lock_ts>:<round>");
    const now = Math.floor(Date.now() / 1000);
    const columns = COLUMNS[name];
    const type = ext === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8";
    const headers: Record<string, string> = {
      "content-type": type,
      "x-data-license": DATA_LICENSE,
      // A range that ended long ago can't change; a live one moves with every settled vault.
      // Datasets need a key, so a shared cache never holds them (see cacheHeaders).
      ...cacheHeaders(c, to <= now - FINAL_AFTER_SECS ? "final" : "live"),
    };
    let text: string;
    let next: string | null = null;
    if (c.get("sandbox")) {
      const row = sampleRow(name, columns);
      text =
        ext === "csv"
          ? `${columns.map((col) => col.name).join(",")}\r\n${columns
              .map((col) => String(row[col.name] ?? ""))
              .join(",")}\r\n`
          : `${JSON.stringify(row)}\n`;
    } else {
      const { body, done } = streamExport(
        c.env.DB,
        { dataset: name, from, to, limit: q.limit, cursor: cursor ?? undefined },
        ext,
        { dataset: name, from, to, indexerCursor: null, builtAt: now },
      );
      text = await new Response(body).text();
      next = (await done).next;
    }
    if (text.length > MAX_BODY_BYTES) {
      throw new ApiException("bad_request", "Page too large, use a smaller limit");
    }
    if (next) headers["x-next-cursor"] = next;
    const etag = `"${(await sha256Hex(`${text}|${next ?? ""}`)).slice(0, 32)}"`;
    headers.etag = etag;
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    return c.body(text, 200, headers);
  },
);
