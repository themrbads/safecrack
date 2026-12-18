// Calls to /api/v1/partners, /api/v1/p and /api/v1/admin/partners (workstream: partners).
// Same-origin cookie session. No response carries a wallet; people arrive as profile cards.
import type { ProfileCard } from "@safecrack/shared";
import type {
  CampaignStatus,
  DayCounts,
  PartnerKind,
  PartnerRole,
  PartnerScope,
  PartnerStatus,
  PublicPartner,
  RewardConfig,
} from "@safecrack/shared/partners";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export class PartnerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const partnersBase = () => accountBase(API);

async function send<T>(method: string, path: string, init: { json?: unknown; raw?: Blob } = {}): Promise<T> {
  const base = partnersBase();
  if (!base) throw new PartnerError("Partners need the Safecrack server, which this build doesn't use", 0);
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.raw) {
    headers["content-type"] = init.raw.type || "application/octet-stream";
    body = init.raw;
  }
  const r = await fetch(`${base}${path}`, { method, credentials: "include", headers, body });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new PartnerError(errorText(j, r.status), r.status);
  return j as T;
}
const get = <T>(path: string) => send<T>("GET", path);
const post = <T>(path: string, json?: unknown) => send<T>("POST", path, { json: json ?? {} });
const put = <T>(path: string, json: unknown) => send<T>("PUT", path, { json });

/** The logo as an <img> source: same origin, served with nosniff and a sandbox policy. */
export const logoSrc = (slug: string) => `${partnersBase() ?? ""}/p/${slug}/logo`;
/** A partner's own link, counted then sent on (only the index is in the URL). */
export const goHref = (slug: string, i: number) => `${partnersBase() ?? ""}/p/${slug}/go?i=${i}`;

export interface TeamPartner {
  slug: string;
  name: string;
  kind: PartnerKind;
  status: PartnerStatus;
  tagline: string;
  description: string;
  links: string[];
  accent: string | null;
  shownAccent: string;
  accentWarning: string | null;
  hasLogo: boolean;
  followers: number;
  createdAt: number;
  decidedAt: number | null;
  role?: PartnerRole;
}
export interface CampaignView {
  id: string;
  title: string;
  theme: string;
  status: CampaignStatus;
  pool: string | null;
  startsAt: number;
  endsAt: number;
  fundingPlan: string;
  adminNote: string;
  rewards: RewardConfig;
}
export interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  status: "pending" | "approved" | "rejected";
  admin_note: string;
  created_at: number;
  decided_at: number | null;
  sent_done_at: number | null;
}
export interface Dashboard {
  partner: TeamPartner;
  team: { role: PartnerRole; you: boolean; card: ProfileCard | null }[];
  campaigns: CampaignView[];
  announcements: AnnouncementRow[];
  keys: { available: PartnerScope[]; grants: { keyId: string; scopes: PartnerScope[]; grantedAt: number }[] };
  limits: { openCampaigns: number; logoMaxBytes: number; announcementMax: number };
}
export interface Analytics {
  days: DayCounts[];
  totals: Omit<DayCounts, "day">;
  funding: { total: string; rows: { signature: string; amount: string; at: string; url: string }[] };
}
export interface AdminCampaignRow {
  id: string;
  slug: string;
  name: string;
  title: string;
  theme: string;
  starts_at: number;
  ends_at: number;
  funding_plan: string;
  status: CampaignStatus;
  pool: string | null;
}
export interface AdminAnnouncementRow {
  id: string;
  slug: string;
  name: string;
  title: string;
  body: string;
  created_at: number;
}
export interface AdminPartner extends TeamPartner {
  note: string;
  applicant: ProfileCard | null;
}

export interface ApplyBody {
  name: string;
  slug: string;
  kind: PartnerKind;
  brand: { tagline: string; description: string; accent?: string; links: string[] };
  note: string;
  turnstileToken?: string;
}
export interface BrandBody {
  tagline?: string;
  description?: string;
  accent?: string;
  links?: string[];
}

export const apply = (b: ApplyBody) => post<{ partner: TeamPartner }>("/partners", b);
export const mine = () => get<{ partners: TeamPartner[] }>("/partners/mine");
export const dashboard = (slug: string) => get<Dashboard>(`/partners/${slug}`);
export const saveBrand = (slug: string, b: BrandBody) => put<{ partner: TeamPartner }>(`/partners/${slug}/brand`, b);
export const uploadLogo = (slug: string, file: Blob) =>
  send<{ logo: { type: string; bytes: number } }>("PUT", `/partners/${slug}/logo`, { raw: file });
export const addEditor = (slug: string, wallet: string) => post<{ ok: true }>(`/partners/${slug}/members`, { wallet });
export const requestCampaign = (slug: string, b: { title: string; theme: string; startsAt: number; days: number; fundingPlan: string }) =>
  post<{ campaign: { id: string; status: string } }>(`/partners/${slug}/campaigns`, b);
export const cancelCampaign = (slug: string, id: string) => post<{ ok: true }>(`/partners/${slug}/campaigns/${id}/cancel`);
export const saveRewards = (slug: string, id: string, b: RewardConfig) => put<{ ok: true }>(`/partners/${slug}/campaigns/${id}/rewards`, b);
export const analytics = (slug: string, id: string) => get<Analytics>(`/partners/${slug}/campaigns/${id}/analytics`);
export const postAnnouncement = (slug: string, b: { title: string; body: string }) =>
  post<{ announcement: { id: string; status: string } }>(`/partners/${slug}/announcements`, b);

export const publicPartner = (slug: string, embed = false) => get<{ partner: PublicPartner }>(`/p/${slug}${embed ? "?embed=1" : ""}`);
export const following = (slug: string) => get<{ following: boolean }>(`/p/${slug}/follow`);
export const follow = (slug: string) => post<{ following: boolean }>(`/p/${slug}/follow`);
export const unfollow = (slug: string) => send<{ following: boolean }>("DELETE", `/p/${slug}/follow`);

export const adminPartners = (status: PartnerStatus) => get<{ partners: AdminPartner[] }>(`/admin/partners?status=${status}`);
export const adminDecide = (slug: string, decision: "approve" | "reject" | "suspend" | "reinstate", note = "") =>
  post<{ partner: TeamPartner }>(`/admin/partners/${slug}/decision`, { decision, note });
export const adminCampaigns = () => get<{ campaigns: AdminCampaignRow[] }>("/admin/partners/campaigns?status=requested");
export const adminDecideCampaign = (id: string, decision: "activate" | "reject" | "end", extra: { pool?: string; note?: string } = {}) =>
  post<{ campaign: { id: string; status: string; pool: string | null } }>(`/admin/partners/campaigns/${id}/decision`, {
    decision,
    note: "",
    ...extra,
  });
export const adminAnnouncements = () => get<{ announcements: AdminAnnouncementRow[] }>("/admin/partners/announcements");
export const adminDecideAnnouncement = (id: string, decision: "approve" | "reject", note = "") =>
  post<{ ok: true }>(`/admin/partners/announcements/${id}/decision`, { decision, note });
export const adminGrantKey = (slug: string, keyId: string, scopes: PartnerScope[]) =>
  put<{ ok: true }>(`/admin/partners/${slug}/keys`, { keyId, scopes });
