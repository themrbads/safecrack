// Owned by workstream: moderation. "Download my data" (F17.7.01, GDPR Article 20 style): your
// own posts, reactions, follows, blocks, DMs you sent, reports you filed and actions against you,
// as JSON, built on request in pages of 200 rows. Each workstream registers a source for its own
// tables (registerExportSource), so this file never reads another workstream's tables.
// Rule for every source: only rows the caller wrote or that are about the caller, never another
// person's text (a report you filed keeps the reason, not the reported text).
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { decodeCursor, encodeCursor } from "./reports";

export const EXPORT_PAGE = 200;

export interface ExportPage {
  rows: unknown[];
  /** Opaque cursor for the next page of this source, or null when it's done. */
  next: string | null;
}

export type ExportSource = (
  env: Env,
  wallet: string,
  cursor: string | null,
  limit: number,
) => Promise<ExportPage>;

const sources = new Map<string, ExportSource>();

/** Call once at module load with a short stable name ("posts", "follows", "dms_sent"). */
export function registerExportSource(name: string, source: ExportSource): void {
  sources.set(name, source);
}

export function exportSourceNames(): string[] {
  return [...sources.keys()].sort();
}

interface Cursor {
  source: string;
  cursor: string | null;
}

const encode = (c: Cursor) => encodeCursor(c);
/** Any shape other than {source: a known source, cursor: null | short string} is a 400. */
function decode(raw: string): Cursor {
  const c = decodeCursor<Cursor>(
    raw,
    (v) =>
      typeof v.source === "string" &&
      sources.has(v.source) &&
      (v.cursor === null || (typeof v.cursor === "string" && v.cursor.length <= 64)),
  );
  return c as Cursor;
}

/** One page: rows of one source, and the cursor for the next page (next source when done). */
export async function exportPage(
  env: Env,
  wallet: string,
  rawCursor: string | null,
): Promise<{ source: string; rows: unknown[]; next: string | null; sources: string[] }> {
  const names = exportSourceNames();
  const at = rawCursor ? decode(rawCursor) : { source: names[0] as string, cursor: null };
  const source = sources.get(at.source) as ExportSource;
  const page = await source(env, wallet, at.cursor, EXPORT_PAGE);
  let next: string | null = null;
  if (page.next) next = encode({ source: at.source, cursor: page.next });
  else {
    const following = names[names.indexOf(at.source) + 1];
    if (following) next = encode({ source: following, cursor: null });
  }
  return { source: at.source, rows: page.rows.slice(0, EXPORT_PAGE), next, sources: names };
}

/** A keyset source over one of moderation's own tables, by integer id or rowid-like key. */
function idSource(sql: string): ExportSource {
  return async (env, wallet, cursor, limit) => {
    if (cursor !== null && !/^\d{1,15}$/.test(cursor))
      throw new ApiException("bad_request", "Bad cursor");
    const after = cursor ? Number(cursor) : 0;
    const { results } = await env.DB.prepare(sql)
      .bind(wallet, after, limit + 1)
      .all<{ id: number }>();
    const rows = results.slice(0, limit);
    const last = rows[rows.length - 1];
    return { rows, next: results.length > limit && last ? String(last.id) : null };
  };
}

registerExportSource("blocks", async (env, wallet, cursor, limit) => {
  // Keyset on the primary key (blocker, blocked), so pages never overlap.
  const { results } = await env.DB.prepare(
    `SELECT blocked AS wallet, created_at AS createdAt FROM blocks
     WHERE blocker = ?1 AND blocked > ?2 ORDER BY blocked LIMIT ?3`,
  )
    .bind(wallet, cursor ?? "", limit + 1)
    .all<{ wallet: string; createdAt: number }>();
  const rows = results.slice(0, limit);
  const last = rows[rows.length - 1];
  return { rows, next: results.length > limit && last ? last.wallet : null };
});
registerExportSource(
  "reports_filed",
  idSource(
    `SELECT id, target_kind AS targetKind, target_id AS targetId, scope, reason, note, status, created_at AS createdAt
     FROM reports WHERE reporter = ?1 AND id > ?2 ORDER BY id LIMIT ?3`,
  ),
);
registerExportSource(
  "moderation_actions",
  idSource(
    `SELECT id, scope, kind, reason, target_kind AS targetKind, target_id AS targetId, snapshot,
            created_at AS createdAt, expires_at AS expiresAt, lifted_at AS liftedAt
     FROM sanctions WHERE wallet = ?1 AND id > ?2 ORDER BY id LIMIT ?3`,
  ),
);
registerExportSource(
  "appeals",
  idSource(
    `SELECT id, sanction_id AS sanctionId, text, status, created_at AS createdAt, reviewed_at AS reviewedAt
     FROM appeals WHERE wallet = ?1 AND id > ?2 ORDER BY id LIMIT ?3`,
  ),
);
registerExportSource("guidelines", async (env, wallet) => {
  const { results } = await env.DB.prepare(
    "SELECT version, accepted_at AS acceptedAt FROM safety_acceptances WHERE wallet = ?1",
  )
    .bind(wallet)
    .all();
  return { rows: results, next: null };
});
registerExportSource("sessions", async (env, wallet) => {
  const { results } = await env.DB.prepare(
    `SELECT created_at AS createdAt, last_seen AS lastSeen, expires_at AS expiresAt
     FROM sessions WHERE wallet = ?1 ORDER BY created_at LIMIT 50`,
  )
    .bind(wallet)
    .all();
  return { rows: results, next: null };
});
