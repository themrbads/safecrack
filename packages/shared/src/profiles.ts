// Owned by workstream: profiles-stats. The profile edit schema; the rules live in handles.ts
// (zod-free, so the app can import them alone). ADR 0010.
import { z } from "zod";
import { AVATAR_PRESETS, BIO_MAX, DISPLAY_NAME_MAX, VISIBILITY } from "./handles";

export * from "./handles";

/** PUT /api/v1/profiles/me. Every field optional; null clears display name or bio. */
export const profileUpdateSchema = z
  .object({
    handle: z.string().max(40),
    displayName: z.string().trim().max(DISPLAY_NAME_MAX).nullable(),
    bio: z.string().trim().max(BIO_MAX).nullable(),
    avatar: z.enum(AVATAR_PRESETS as [string, ...string[]]),
    walletVisibility: z.enum(VISIBILITY.wallet),
    profileVisibility: z.enum(VISIBILITY.profile),
    hideFromBoards: z.boolean(),
  })
  .partial()
  .strict();
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
