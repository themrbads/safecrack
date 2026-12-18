// Owned by workstream: embed-portal. zod schemas for the widget's data route (the widget itself
// imports only ./embed, so zod never ships to a stranger's page).
import { z } from "zod";
import type { EmbedCall, EmbedPayload, EmbedTournament, EmbedVault } from "./embed";

export const zEmbedCall = z.object({
  label: z.string(),
  yesPct: z.number().nullable(),
  hit: z.boolean().nullable(),
}) satisfies z.ZodType<EmbedCall>;

export const zEmbedVault = z.object({
  id: z.number().int(),
  state: z.enum(["open", "locked", "settled", "void"]),
  lockTs: z.number().int(),
  endTs: z.number().int(),
  pot: z.number(),
  ticketPrice: z.number(),
  tickets: z.number().int(),
  calls: z.array(zEmbedCall),
  winners: z.number().int().nullable(),
}) satisfies z.ZodType<EmbedVault>;

export const zEmbedTournament = z.object({
  name: z.string(),
  endsTs: z.number().int(),
  players: z.number().int(),
}) satisfies z.ZodType<EmbedTournament>;

export const zEmbedPayload = z.object({
  now: z.number().int(),
  vault: zEmbedVault.nullable(),
  tournament: zEmbedTournament.nullable(),
}) satisfies z.ZodType<EmbedPayload>;
