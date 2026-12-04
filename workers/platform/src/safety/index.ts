// Owned by workstream: moderation. The safety contract (docs/roadmap/briefs/wave3-contracts.md,
// section 1). Every Wave 3 write path calls canPostIn or canInteract first, then checkContent for
// text, and every list of other people's content drops blockedSet() members.
// Decisions and the server/client enforcement split: docs/adr/0013-safety-model.md.
import {
  type ContentCheckInput,
  type ContentCheckResult,
  type ContentKind,
  GLOBAL_SCOPE,
  NOT_AVAILABLE,
  type InteractAction,
  type Permission,
  type PostKind,
  permissionsFor,
  REFUSAL_MESSAGES,
  type Role,
  type ScopeRef,
  scopeKey,
  type Verdict,
  verdictFor,
} from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { rateLimit, refundLimit } from "../lib/rate-limit";
import { hasAcceptedGuidelines, isNewAccount } from "./accounts";
import { blockedSet } from "./blocks";
import { classify } from "./classifier";
import { textHash } from "./heuristics";
import { scopePolicy } from "./registry";
import { activeSanctions, globalRole, sanctionFor } from "./sanctions";

export { acceptGuidelines, hasAcceptedGuidelines, isNewAccount } from "./accounts";
export { blockedSet, registerBlockHook } from "./blocks";
export { type ContentClassifier, registerAiClassifier } from "./classifier";
export {
  type ContentAdapter,
  type ContentInfo,
  contentAdapter,
  registerContentAdapter,
  type RetentionCutoffs,
  registerScopePolicy,
  type ScopePolicy,
  scopePolicy,
} from "./registry";
export { globalRole } from "./sanctions";

/** New accounts (under 1 hour, no ticket) may make this many posts and replies a day. */
export const NEW_ACCOUNT_POSTS_PER_DAY = 3;

const OK: Verdict = { ok: true };

/**
 * May `actor` do `action` to `target`? Refuses when either has blocked the other ("blocked") or
 * the actor is muted or banned site-wide ("sanctioned"). For "dm" it also applies the target's
 * DM privacy from social-graph: "nobody" refuses, "followers" needs the actor to follow the
 * target ("privacy"). "requests" and "everyone" pass: chat turns a first DM from a stranger into
 * a request. Cost: two cached reads, plus two for a DM.
 */
export async function canInteract(
  env: Env,
  actor: string,
  target: string,
  action: InteractAction,
): Promise<Verdict> {
  if (actor === target) return OK;
  const [blocked, sanctions] = await Promise.all([
    blockedSet(env, actor),
    activeSanctions(env, actor),
  ]);
  if (blocked.has(target)) return { ok: false, reason: "blocked" };
  if (sanctionFor(sanctions, GLOBAL_SCOPE)) return { ok: false, reason: "sanctioned" };
  if (action === "dm") {
    // Loaded on use so social-graph can import this module at load without a cycle.
    const { getPrivacy, isFollowing } = await import("../social/graph");
    const { dm } = await getPrivacy(env, target);
    if (dm === "nobody") return { ok: false, reason: "privacy" };
    if (dm === "followers" && !(await isFollowing(env, actor, target))) {
      return { ok: false, reason: "privacy" };
    }
  }
  return OK;
}

/**
 * May `actor` write in `scope`? In order: an active mute or ban (site-wide or in this scope),
 * accepted guidelines, the scope's own policy (membership, read-only rooms), and the new-account
 * limit (3 posts and replies a day; messages are limited by chat). Counts one hit on the
 * new-account limit when it allows a post, so call it once per write, right before writing.
 */
export async function canPostIn(
  env: Env,
  actor: string,
  scope: ScopeRef,
  kind: PostKind,
): Promise<Verdict> {
  const sanctions = await activeSanctions(env, actor);
  if (sanctionFor(sanctions, scopeKey(scope))) return { ok: false, reason: "sanctioned" };
  if (!(await hasAcceptedGuidelines(env, actor))) return { ok: false, reason: "guidelines" };
  const policy = await scopePolicy(scope.kind).canPost(env, actor, scope.id, kind);
  if (!policy.ok) return policy;
  if (kind !== "message" && (await isNewAccount(env, actor))) {
    try {
      await rateLimit(env, `safety:new-posts:${actor}`, NEW_ACCOUNT_POSTS_PER_DAY, 86_400);
    } catch (err) {
      if (err instanceof ApiException && err.code === "rate_limited") {
        return { ok: false, reason: "rate" };
      }
      throw err;
    }
    markCounted(actor);
  }
  return OK;
}

// canPostIn counted a new-account hit for these wallets (per isolate, best effort). checkContent
// refunds a blocked post's hit only if one is recorded here, so an edit path that calls
// checkContent alone never hands out free posts.
const COUNTED_TTL_MS = 60_000;
const COUNTED_MAX = 2_000;
const counted = new Map<string, number>();

function markCounted(wallet: string): void {
  if (counted.size >= COUNTED_MAX) {
    const oldest = counted.keys().next().value;
    if (oldest !== undefined) counted.delete(oldest);
  }
  counted.delete(wallet);
  counted.set(wallet, Date.now());
}

function takeCounted(wallet: string): boolean {
  const at = counted.get(wallet);
  counted.delete(wallet);
  return at !== undefined && Date.now() - at < COUNTED_TTL_MS;
}

// Repeated text in the last hour, per isolate (best effort: another isolate starts counting from
// zero, which the ADR accepts). hash -> wallet -> count. When full, the oldest entries go first
// (a Map iterates in insertion order), and each entry tracks at most REPEAT_MAX_WALLETS wallets.
const REPEAT_WINDOW_MS = 3_600_000;
const REPEAT_MAX_KEYS = 5_000;
const REPEAT_MAX_WALLETS = 50;
const recent = new Map<string, { at: number; wallets: Map<string, number> }>();

function countRepeats(wallet: string, text: string): { self: number; others: number } {
  const now = Date.now();
  const key = textHash(text);
  let entry = recent.get(key);
  if (!entry || now - entry.at > REPEAT_WINDOW_MS) {
    recent.delete(key);
    while (recent.size >= REPEAT_MAX_KEYS) {
      const oldest = recent.keys().next().value;
      if (oldest === undefined) break;
      recent.delete(oldest);
    }
    entry = { at: now, wallets: new Map() };
    recent.set(key, entry);
  }
  const self = entry.wallets.get(wallet) ?? 0;
  const others = entry.wallets.size - (self > 0 ? 1 : 0);
  if (self > 0 || entry.wallets.size < REPEAT_MAX_WALLETS) entry.wallets.set(wallet, self + 1);
  return { self, others };
}

export function clearRepeatCache(): void {
  recent.clear();
}

/** Longest text checkContent reads; anything longer is scored on its first part. */
export const CHECK_MAX_CHARS = 4_000;

/**
 * Score text before it is stored. `allow`: store it. `hold`: store it hidden (only the author
 * sees it) and call reportHeld() so it reaches the queue. `block`: don't store it; answer with
 * a plain message. Pure CPU apart from one cached account read.
 */
export async function checkContent(
  env: Env,
  input: ContentCheckInput,
): Promise<ContentCheckResult> {
  const text = input.text.slice(0, CHECK_MAX_CHARS);
  const isNew = await isNewAccount(env, input.wallet);
  const repeats = countRepeats(input.wallet, text);
  const r = await classify(
    env,
    { text, kind: input.kind, scope: input.scope },
    {
      isNewAccount: isNew,
      links: input.links,
      repeatsBySelf: repeats.self,
      repeatsByOthers: repeats.others,
    },
  );
  const verdict = verdictFor(r.score);
  // A blocked post never happens, so give back the new-account post canPostIn counted. The
  // verdict is already decided: a failed refund is logged, never thrown.
  if (verdict === "block" && isNew && (input.kind === "post" || input.kind === "reply")) {
    if (takeCounted(input.wallet)) {
      try {
        await refundLimit(env, `safety:new-posts:${input.wallet}`);
      } catch (err) {
        log("error", "safety.refund_failed", { wallet: input.wallet, error: String(err) });
      }
    }
  }
  return { verdict, labels: r.labels, score: r.score };
}

/**
 * Put content that checkContent held (or a target auto-held by report brigading) into the
 * moderator queue. Idempotent per target. `snapshot` is the text at hold time.
 */
export interface HeldItem {
  kind: ContentKind;
  id: string;
  scope: ScopeRef;
  author: string;
  text: string;
  labels: string[];
}

// Held items whose queue write failed, retried on the next reportHeld call and by the hourly job
// (retryHeld). Per isolate, so best effort: the content stays hidden and the error log is the alert.
const HELD_RETRY_MAX = 200;
const heldRetry: HeldItem[] = [];

/** Queue a held item; a D1 failure is logged and the item queued for retry, never thrown. */
export async function reportHeld(env: Env, held: HeldItem): Promise<void> {
  try {
    await writeHeld(env, held);
  } catch (err) {
    log("error", "safety.report_held_failed", { kind: held.kind, id: held.id, error: String(err) });
    if (heldRetry.length < HELD_RETRY_MAX) heldRetry.push(held);
    return;
  }
  await retryHeld(env);
}

/** Retry queued writes once each; whatever fails again stays queued. Returns how many went through. */
export async function retryHeld(env: Env): Promise<number> {
  const batch = heldRetry.splice(0, heldRetry.length);
  let done = 0;
  for (const h of batch) {
    try {
      await writeHeld(env, h);
      done++;
    } catch {
      heldRetry.push(h);
    }
  }
  return done;
}

async function writeHeld(env: Env, held: HeldItem): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const scope = scopeKey(held.scope);
  const snapshot = JSON.stringify({ text: held.text, author: held.author, createdAt: now });
  const labels = JSON.stringify(held.labels);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO reports (reporter, target_kind, target_id, scope, reason, note, snapshot, weight, created_at)
       SELECT 'system', ?1, ?2, ?3, 'spam', ?4, ?5, 1, ?6
       WHERE NOT EXISTS (SELECT 1 FROM reports WHERE reporter = 'system' AND target_kind = ?1 AND target_id = ?2 AND status = 'open')
         AND NOT EXISTS (SELECT 1 FROM report_targets WHERE target_kind = ?1 AND target_id = ?2 AND status != 'open')`,
    ).bind(held.kind, held.id, scope, held.labels.join(","), snapshot, now),
    // A moderator's earlier decision on this target stands: closed rows are not reopened.
    env.DB.prepare(
      `INSERT INTO report_targets (target_kind, target_id, scope, author, status, open_reports, weight, held, labels, snapshot, first_at, last_at)
       VALUES (?1, ?2, ?3, ?4, 'open', 1, 1, 1, ?5, ?6, ?7, ?7)
       ON CONFLICT (target_kind, target_id) DO UPDATE SET
         held = 1, labels = excluded.labels, last_at = excluded.last_at,
         open_reports = (SELECT COUNT(*) FROM reports WHERE target_kind = ?1 AND target_id = ?2 AND status = 'open')
       WHERE report_targets.status = 'open'`,
    ).bind(held.kind, held.id, scope, held.author, labels, snapshot, now),
  ]);
}

/** The wallet's role in `scope`: a global role first, then the scope policy's roleOf. */
export async function roleIn(env: Env, wallet: string, scope: ScopeRef): Promise<Role | null> {
  const g = await globalRole(env, wallet);
  if (g) return g;
  const policy = scopePolicy(scope.kind);
  return policy.roleOf ? policy.roleOf(env, wallet, scope.id) : null;
}

/** Global staff by their role's permissions, everyone else through the scope's policy. */
export async function canModerate(
  env: Env,
  wallet: string,
  scope: ScopeRef,
  permission: Permission,
): Promise<boolean> {
  const g = await globalRole(env, wallet);
  if (g) return permissionsFor(g).includes(permission);
  return scopePolicy(scope.kind).canModerate(env, wallet, scope.id, permission);
}

/**
 * Turn a refusal into the shared error shape. "blocked" and "privacy" answer exactly like a
 * missing user (404 "Not available"), so nobody learns they were blocked.
 */
export function assertAllowed(verdict: Verdict): void {
  if (verdict.ok) return;
  const message = REFUSAL_MESSAGES[verdict.reason];
  switch (verdict.reason) {
    case "blocked":
    case "privacy":
      throw new ApiException("not_found", NOT_AVAILABLE);
    case "rate":
      throw new ApiException("rate_limited", message, { reason: verdict.reason });
    default:
      throw new ApiException("forbidden", message, { reason: verdict.reason });
  }
}
