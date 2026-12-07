// Owned by workstream: ai-market-community. The seam to ai-assistant's gateway (ADR 0023, PR #48).
// Everything here calls the model through `aiDeps.runAi` and never touches `env.AI`. Until the
// gateway is on main the default answers "flag_off" (no AI, templates stay); the one-line switch to
// the real `runAi` lives in `bindGateway()` below and tests inject a scripted fake.
import type { Env } from "../lib/env";

export type AiBucketName = "chat" | "market" | "community" | "moderation" | "embed";

export interface AiMessageLike {
  role: "system" | "user" | "assistant";
  content: string;
}

export type AiResult =
  | { ok: true; text: string; neurons: number; model: string }
  | { ok: false; reason: "budget" | "user_cap" | "model_error" | "flag_off" };

export interface RunAiRequest {
  bucket: AiBucketName;
  messages: AiMessageLike[];
  /** Ceiling for one call; a bigger estimate is refused as "budget" before anything is spent. */
  maxNeurons: number;
  maxTokens?: number;
  json?: boolean;
}

export type RunAi = (env: Env, input: RunAiRequest) => Promise<AiResult>;

/** Embeddings go through the gateway's `embed` bucket too (bge-small, 384 dimensions). */
export interface EmbedRequest {
  bucket: "embed";
  texts: string[];
  maxNeurons: number;
}
export type EmbedResult =
  | { ok: true; vectors: number[][]; neurons: number; model: string }
  | { ok: false; reason: "budget" | "user_cap" | "model_error" | "flag_off" };
export type Embed = (env: Env, input: EmbedRequest) => Promise<EmbedResult>;

const unavailable: RunAi = async () => ({ ok: false, reason: "flag_off" });
const noEmbed: Embed = async () => ({ ok: false, reason: "flag_off" });

export const aiDeps: { runAi: RunAi; embed: Embed } = { runAi: unavailable, embed: noEmbed };

/** Tests only: swap the model for a scripted one. */
export function setRunAi(fn: RunAi | null): void {
  aiDeps.runAi = fn ?? unavailable;
}

/** Tests only: swap the embedding model for a scripted one. */
export function setEmbed(fn: Embed | null): void {
  aiDeps.embed = fn ?? noEmbed;
}
