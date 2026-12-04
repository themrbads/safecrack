// TODO(communities-stub): local copy of moderation's safety contract (wave3-contracts.md section 1)
// until `workers/platform/src/safety/` and `packages/shared/src/safety.ts` merge. Same names and
// signatures; after `wt sync`, delete this file and import from "../safety" and
// "@safecrack/shared/safety" instead.
import type { Env } from "../lib/env";

export type ScopeKind = "public" | "community" | "group" | "tournament" | "dm";
export type PostKind = "post" | "reply" | "message";
export type RefusalReason = "blocked" | "sanctioned" | "privacy" | "rate" | "held" | "guidelines";
export type Verdict = { ok: true } | { ok: false; reason: RefusalReason };
export type ScopeRole = "owner" | "admin" | "mod" | "member";
export type Permission =
  | "remove_content"
  | "warn"
  | "mute"
  | "ban"
  | "pin"
  | "edit_rules"
  | "manage_roles"
  | "view_reports";

const ALL: readonly Permission[] = [
  "remove_content",
  "warn",
  "mute",
  "ban",
  "pin",
  "edit_rules",
  "manage_roles",
  "view_reports",
];
const ROLE_PERMISSIONS: Record<ScopeRole, readonly Permission[]> = {
  owner: ALL,
  admin: ["remove_content", "warn", "mute", "ban", "pin", "edit_rules", "view_reports"],
  mod: ["remove_content", "warn", "mute", "pin", "view_reports"],
  member: [],
};

export function permissionsFor(role: ScopeRole | null | undefined): readonly Permission[] {
  return role ? ROLE_PERMISSIONS[role] : [];
}

export interface ScopePolicy {
  canRead(env: Env, wallet: string | null, scopeId: string | undefined): Promise<boolean>;
  canPost(env: Env, wallet: string, scopeId: string | undefined, kind: PostKind): Promise<Verdict>;
  canModerate(
    env: Env,
    wallet: string,
    scopeId: string | undefined,
    permission: Permission,
  ): Promise<boolean>;
  roleOf?(env: Env, wallet: string, scopeId: string | undefined): Promise<ScopeRole | null>;
}

export const scopePolicies = new Map<ScopeKind, ScopePolicy>();

export function registerScopePolicy(kind: ScopeKind, policy: ScopePolicy): void {
  scopePolicies.set(kind, policy);
}
