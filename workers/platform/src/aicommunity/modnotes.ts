// Owned by workstream: ai-market-community. What the moderator sees beside a held item the AI
// helper influenced, and the "that hold was right or wrong" marks (F7.4.05, 06). The helper's
// labels ride on the queue's own `report_targets.labels` (moderation's seam adds "classifier"),
// so nothing is copied and no text or wallet is stored here: only ids, labels and the verdict.
import { AI_LABELS, type AiFeedbackBody, type AiLabel, type AiNote } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { viewableScope } from "../safety/reports";

export const NOTES_MAX = 40;

interface TargetRow {
  target_kind: string;
  target_id: string;
  scope: string;
  labels: string | null;
}

const aiLabelsOf = (raw: string | null): AiLabel[] | null => {
  let all: unknown;
  try {
    all = raw ? JSON.parse(raw) : [];
  } catch {
    return null;
  }
  if (!Array.isArray(all) || !all.includes("classifier")) return null;
  return all.filter((l): l is AiLabel => AI_LABELS.includes(l as AiLabel));
};

export const whyHeld = (labels: AiLabel[]): string =>
  `A helper thought this looked like ${labels.length ? labels.join(", ") : "something to check"}. It only suggests a hold; a moderator decides.`;

/** Held targets that may be moderated by `me`, among `targets` ("post:abc"). */
async function moderatable(
  env: Env,
  me: string,
  targets: [string, string][],
): Promise<TargetRow[]> {
  if (!targets.length) return [];
  const placeholders = targets.map((_, i) => `(?${2 * i + 1}, ?${2 * i + 2})`).join(", ");
  const { results } = await env.DB.prepare(
    `SELECT target_kind, target_id, scope, labels FROM report_targets
     WHERE held = 1 AND (target_kind, target_id) IN (VALUES ${placeholders})`,
  )
    .bind(...targets.flat())
    .all<TargetRow>();
  const ok = new Map<string, boolean>();
  const out: TargetRow[] = [];
  for (const r of results) {
    if (!ok.has(r.scope)) {
      ok.set(
        r.scope,
        await viewableScope(env, me, r.scope).then(
          () => true,
          () => false,
        ),
      );
    }
    if (ok.get(r.scope)) out.push(r);
  }
  return out;
}

/** Notes for the held, AI-influenced items among `targets` that this moderator may see. */
export async function aiNotes(env: Env, me: string, raw: string): Promise<AiNote[]> {
  const targets = raw
    .split(",")
    .slice(0, NOTES_MAX)
    .map((t) => t.trim().split(":") as [string, string])
    .filter((t) => t.length === 2 && t[0] && t[1] && t[1].length <= 80);
  const rows = await moderatable(env, me, targets);
  const notes: AiNote[] = [];
  const marks = rows.length
    ? await env.DB.prepare(
        `SELECT item_kind, item_id, verdict FROM ai_feedback WHERE moderator = ?1
         AND (item_kind, item_id) IN (VALUES ${rows.map((_, i) => `(?${2 * i + 2}, ?${2 * i + 3})`).join(", ")})`,
      )
        .bind(me, ...rows.flatMap((r) => [r.target_kind, r.target_id]))
        .all<{ item_kind: string; item_id: string; verdict: "right" | "wrong" }>()
    : { results: [] };
  const verdicts = new Map(marks.results.map((m) => [`${m.item_kind}:${m.item_id}`, m.verdict]));
  for (const r of rows) {
    const labels = aiLabelsOf(r.labels);
    if (!labels) continue;
    notes.push({
      kind: r.target_kind,
      id: r.target_id,
      labels,
      why: whyHeld(labels),
      verdict: verdicts.get(`${r.target_kind}:${r.target_id}`) ?? null,
    });
  }
  return notes;
}

/** Record "the hold was right/wrong". Only for a held item the helper influenced. One row per moderator per item. */
export async function recordFeedback(
  env: Env,
  me: string,
  body: AiFeedbackBody,
  now: number,
): Promise<void> {
  const [row] = (await moderatable(env, me, [[body.kind, body.id]])).filter(
    (r) => aiLabelsOf(r.labels) !== null,
  );
  // One answer for "no such item", "not yours to moderate" and "the helper wasn't involved".
  if (!row) throw new ApiException("not_found", "Not available");
  await env.DB.prepare(
    `INSERT INTO ai_feedback (item_kind, item_id, moderator, labels, verdict, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (item_kind, item_id, moderator)
       DO UPDATE SET verdict = excluded.verdict, created_at = excluded.created_at`,
  )
    .bind(
      row.target_kind,
      row.target_id,
      me,
      JSON.stringify(aiLabelsOf(row.labels) ?? []),
      body.verdict,
      now,
    )
    .run();
}
