import type { AiFeedbackBody, AiNotesResponse, AskSearchResponse, DigestView, TrendingTopicsResponse } from "@safecrack/shared";
import { aiReq } from "../../lib/ai-api";

export const communityDigest = (slug: string) =>
  aiReq<{ digest: DigestView | null }>("GET", `/communities/${encodeURIComponent(slug)}/digest`);
export const trendingTopics = () => aiReq<TrendingTopicsResponse>("GET", "/digest/trending");
export const askSearch = (q: string) => aiReq<AskSearchResponse>("POST", "/discussions/ask-search", { q });
export const aiNotes = (targets: string[]) =>
  aiReq<AiNotesResponse>("GET", `/admin/moderation/ai-notes?targets=${encodeURIComponent(targets.slice(0, 40).join(","))}`);
export const aiFeedback = (body: AiFeedbackBody) => aiReq<{ ok: true }>("POST", "/admin/moderation/ai-feedback", body);
