// Owned by workstream: partners. Partner rows: apply, membership, brand, logo, approval and the
// audit log. Everything a visitor can see goes through `publicView`, which refuses a partner that
// is not approved, so "unapproved is invisible everywhere" lives in one place (ADR 0030, 0031).
import { handleKey } from "@safecrack/shared/handles";
import {
  type ApplyPartner,
  type BrandText,
  type LogoType,
  PARTNER_LIMITS,
  type PartnerKind,
  type PartnerRole,
  type PartnerStatus,
  type PublicPartner,
  partnerSlugKey,
  partnerSlugProblem,
  PARTNER_SLUG_PROBLEMS,
  resolveAccent,
  sniffLogo,
} from "@safecrack/shared/partners";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { nowSecs } from "../lib/db";
import { checkContent } from "../safety";
import { isAdminWallet } from "../communities/store";

export interface PartnerRow {
  id: string;
  slug: string;
  slug_key: string;
  name: string;
  kind: PartnerKind;
  status: PartnerStatus;
  owner: string;
  tagline: string;
  description: string;
  accent: string | null;
  links: string;
  logo_type: string | null;
  logo_at: number | null;
  note: string;
  follower_count: number;
  created_at: number;
  updated_at: number;
  decided_at: number | null;
  decided_by: string | null;
}
/** Every column except the logo blob, which only the logo route reads. */
export const PARTNER_COLUMNS =
  "id, slug, slug_key, name, kind, status, owner, tagline, description, accent, links, logo_type, logo_at, note, follower_count, created_at, updated_at, decided_at, decided_by";

export const newId = (prefix: string): string =>
  `${prefix}_${[...crypto.getRandomValues(new Uint8Array(8))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}`;

export const parseLinks = (s: string): string[] => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const notAvailable = (): never => {
  throw new ApiException("not_found", "Not available");
};

export async function partnerBySlug(
  env: Pick<Env, "DB">,
  slug: string,
): Promise<PartnerRow | null> {
  return env.DB.prepare(`SELECT ${PARTNER_COLUMNS} FROM partners WHERE slug = ?1`)
    .bind(slug)
    .first<PartnerRow>();
}

export async function roleOf(
  env: Pick<Env, "DB">,
  partnerId: string,
  wallet: string | null,
): Promise<PartnerRole | null> {
  if (!wallet) return null;
  const r = await env.DB.prepare(
    "SELECT role FROM partner_members WHERE partner_id = ?1 AND wallet = ?2",
  )
    .bind(partnerId, wallet)
    .first<{ role: PartnerRole }>();
  return r?.role ?? null;
}

/** The partner for a team member (any status, so a pending team can see its own state). */
export async function requireMember(
  env: Env,
  slug: string,
  wallet: string,
  need: PartnerRole = "editor",
): Promise<PartnerRow> {
  const p = await partnerBySlug(env, slug);
  // Same answer for "no such partner" and "not yours": one partner can't probe another.
  if (!p) return notAvailable();
  const role = await roleOf(env, p.id, wallet);
  if (!role || (need === "owner" && role !== "owner")) return notAvailable();
  return p;
}

/**
 * Wallets that count as the partner for funding proof (ADR 0030): the owner's wallet only. An
 * owner can add any wallet as an editor without its consent, so editors must not count or a
 * partner could claim somebody else's PotFunded as its own sponsorship.
 */
export async function ownerWallets(env: Pick<Env, "DB">, partnerId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT wallet FROM partner_members WHERE partner_id = ?1 AND role = 'owner' LIMIT 10",
  )
    .bind(partnerId)
    .all<{ wallet: string }>();
  return results.map((r) => r.wallet);
}

export async function audit(
  env: Pick<Env, "DB">,
  partnerId: string,
  actor: string,
  action: string,
  note = "",
  at = nowSecs(),
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO partner_audit (partner_id, actor, action, note, at) VALUES (?1, ?2, ?3, ?4, ?5)",
  )
    .bind(partnerId, actor, action, note.slice(0, 300), at)
    .run();
}

// ---------- apply ----------

/**
 * A name or slug that matches a claimed handle or a community address (look-alikes included)
 * would let a partner pose as a player or a community, so it is refused.
 */
async function lookalikeTaken(env: Env, slug: string, key: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT
       (SELECT 1 FROM partners WHERE slug = ?1 OR slug_key = ?2 LIMIT 1) AS partner,
       (SELECT 1 FROM communities WHERE slug = ?1 OR slug_key = ?2 LIMIT 1) AS community,
       (SELECT 1 FROM profiles WHERE handle_key = ?3 LIMIT 1) AS handle`,
  )
    .bind(slug, key, handleKey(slug.replace(/-/g, "_")))
    .first<{ partner: number | null; community: number | null; handle: number | null }>();
  return !!(row?.partner || row?.community || row?.handle);
}

export async function applyPartner(
  env: Env,
  wallet: string,
  body: ApplyPartner,
  now = nowSecs(),
): Promise<PartnerRow> {
  const problem = partnerSlugProblem(body.slug);
  if (problem && !isAdminWallet(env, wallet)) {
    throw new ApiException("bad_request", PARTNER_SLUG_PROBLEMS[problem], {
      field: "slug",
      problem,
    });
  }
  if (problem && problem !== "protected") {
    throw new ApiException("bad_request", PARTNER_SLUG_PROBLEMS[problem], {
      field: "slug",
      problem,
    });
  }
  const key = partnerSlugKey(body.slug);
  if (await lookalikeTaken(env, body.slug, key)) {
    throw new ApiException("conflict", "That address is taken or looks like one that is.", {
      field: "slug",
    });
  }
  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM partners WHERE owner = ?1 AND status = 'pending'`,
  )
    .bind(wallet)
    .first<{ n: number }>();
  if ((pending?.n ?? 0) >= PARTNER_LIMITS.pendingPerWallet) {
    throw new ApiException("conflict", "You already have an application waiting for review.");
  }
  await checkText(env, wallet, [body.name, body.brand.tagline, body.brand.description, body.note]);
  const id = newId("pt");
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO partners (id, slug, slug_key, name, kind, status, owner, tagline, description,
           accent, links, note, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)`,
      ).bind(
        id,
        body.slug,
        key,
        body.name,
        body.kind,
        wallet,
        body.brand.tagline,
        body.brand.description,
        body.brand.accent?.toLowerCase() ?? null,
        JSON.stringify(body.brand.links),
        body.note,
        now,
      ),
      env.DB.prepare(
        "INSERT INTO partner_members (partner_id, wallet, role, added_at) VALUES (?1, ?2, 'owner', ?3)",
      ).bind(id, wallet, now),
      env.DB.prepare(
        "INSERT INTO partner_audit (partner_id, actor, action, note, at) VALUES (?1, ?2, 'apply', '', ?3)",
      ).bind(id, wallet, now),
    ]);
  } catch (err) {
    // The unique slug and slug_key columns decide a race between two applications.
    if (String(err).includes("UNIQUE")) {
      throw new ApiException("conflict", "That address is taken or looks like one that is.", {
        field: "slug",
      });
    }
    throw err;
  }
  return (await partnerBySlug(env, body.slug)) as PartnerRow;
}

/** Block or hold hostile text. `hold` is treated as a refusal here: nothing partner-made is public unreviewed anyway. */
export async function checkText(env: Env, wallet: string, parts: string[]): Promise<void> {
  const text = parts.filter(Boolean).join("\n");
  if (!text) return;
  const r = await checkContent(env, {
    wallet,
    scope: { kind: "public" },
    kind: "community",
    text,
  });
  if (r.verdict !== "allow") {
    throw new ApiException("bad_request", "That text can't be used. Please reword it.", {
      field: "text",
    });
  }
}

// ---------- brand and logo ----------

export async function updateBrand(
  env: Env,
  p: PartnerRow,
  wallet: string,
  brand: Partial<BrandText>,
  now = nowSecs(),
): Promise<PartnerRow> {
  await checkText(env, wallet, [brand.tagline ?? "", brand.description ?? ""]);
  await env.DB.prepare(
    `UPDATE partners SET tagline = COALESCE(?2, tagline), description = COALESCE(?3, description),
       accent = COALESCE(?4, accent), links = COALESCE(?5, links), updated_at = ?6
     WHERE id = ?1`,
  )
    .bind(
      p.id,
      brand.tagline ?? null,
      brand.description ?? null,
      brand.accent?.toLowerCase() ?? null,
      brand.links ? JSON.stringify(brand.links) : null,
      now,
    )
    .run();
  await audit(env, p.id, wallet, "brand", "", now);
  return (await partnerBySlug(env, p.slug)) as PartnerRow;
}

export async function setLogo(
  env: Env,
  p: PartnerRow,
  wallet: string,
  bytes: Uint8Array,
  now = nowSecs(),
): Promise<LogoType> {
  if (bytes.length === 0 || bytes.length > PARTNER_LIMITS.logoMaxBytes) {
    throw new ApiException("bad_request", "The logo must be a PNG or WebP of at most 32 KB.", {
      field: "logo",
    });
  }
  const type = sniffLogo(bytes);
  if (!type) {
    throw new ApiException("bad_request", "The logo must be a PNG or WebP of at most 32 KB.", {
      field: "logo",
    });
  }
  // The one-an-hour limit is part of the write, so two uploads at once can't both pass.
  const res = await env.DB.prepare(
    `UPDATE partners SET logo = ?2, logo_type = ?3, logo_at = ?4, updated_at = ?4
      WHERE id = ?1 AND (logo_at IS NULL OR logo_at <= ?5)`,
  )
    .bind(p.id, bytes.slice().buffer, type, now, now - PARTNER_LIMITS.logoEverySecs)
    .run();
  if (res.meta.changes === 0) {
    throw new ApiException("rate_limited", "You can change the logo once an hour.", {
      retryAfter: Math.max(1, (p.logo_at ?? now) + PARTNER_LIMITS.logoEverySecs - now),
    });
  }
  await audit(env, p.id, wallet, "logo", type, now);
  return type;
}

export async function readLogo(
  env: Env,
  slug: string,
): Promise<{ bytes: Uint8Array; type: LogoType } | null> {
  const r = await env.DB.prepare(
    "SELECT logo, logo_type FROM partners WHERE slug = ?1 AND status = 'approved' AND logo IS NOT NULL",
  )
    .bind(slug)
    .first<{ logo: ArrayBuffer | number[]; logo_type: LogoType }>();
  if (!r) return null;
  const bytes = new Uint8Array(r.logo);
  // Belt and braces: the stored bytes are re-checked, the stored type is never trusted.
  const type = sniffLogo(bytes);
  return type ? { bytes, type } : null;
}

export async function addEditor(
  env: Env,
  p: PartnerRow,
  actor: string,
  wallet: string,
  now = nowSecs(),
): Promise<void> {
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM partner_members WHERE partner_id = ?1")
    .bind(p.id)
    .first<{ n: number }>();
  if ((n?.n ?? 0) >= 10)
    throw new ApiException("conflict", "A partner team has at most 10 people.");
  // Only ever an editor: nobody picks any other role than their own.
  await env.DB.prepare(
    "INSERT OR IGNORE INTO partner_members (partner_id, wallet, role, added_at) VALUES (?1, ?2, 'editor', ?3)",
  )
    .bind(p.id, wallet, now)
    .run();
  await audit(env, p.id, actor, "member_add", "", now);
}

// ---------- approval ----------

const dayStart = (now: number) => now - (now % 86_400);

export async function decide(
  env: Env,
  p: PartnerRow,
  admin: string,
  decision: "approve" | "reject" | "suspend" | "reinstate",
  note: string,
  now = nowSecs(),
): Promise<PartnerRow> {
  const allowed: Record<typeof decision, PartnerStatus[]> = {
    approve: ["pending"],
    reject: ["pending"],
    suspend: ["approved"],
    reinstate: ["suspended"],
  };
  if (!allowed[decision].includes(p.status)) {
    throw new ApiException("conflict", `A ${p.status} partner can't be ${decision}d.`);
  }
  if (decision === "approve") {
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM partner_audit WHERE action = 'approve' AND at >= ?1",
    )
      .bind(dayStart(now))
      .first<{ n: number }>();
    if ((n?.n ?? 0) >= PARTNER_LIMITS.approvalsPerDay) {
      throw new ApiException("rate_limited", "Approval limit for today reached. Try tomorrow.");
    }
  }
  const status: PartnerStatus =
    decision === "approve" || decision === "reinstate"
      ? "approved"
      : decision === "suspend"
        ? "suspended"
        : "suspended";
  // A rejected application is kept as suspended: the slug stays reserved and nothing is public.
  await env.DB.prepare(
    "UPDATE partners SET status = ?2, decided_at = ?3, decided_by = ?4, updated_at = ?3 WHERE id = ?1 AND status = ?5",
  )
    .bind(p.id, status, now, admin, p.status)
    .run();
  await audit(env, p.id, admin, decision, note, now);
  return (await partnerBySlug(env, p.slug)) as PartnerRow;
}

// ---------- public view ----------

/** What a visitor sees, or null for anything that isn't approved. The only door for public reads. */
export function publicView(
  p: PartnerRow,
  hasLogo: boolean,
  campaigns: PublicPartner["campaigns"],
): PublicPartner | null {
  if (p.status !== "approved") return null;
  const a = resolveAccent(p.accent);
  return {
    slug: p.slug,
    name: p.name,
    kind: p.kind,
    tagline: p.tagline,
    description: p.description,
    links: parseLinks(p.links),
    hasLogo,
    accent: a.accent,
    onAccent: a.onAccent,
    followers: p.follower_count,
    campaigns,
  };
}
