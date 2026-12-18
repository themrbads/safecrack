// Owned by workstream: head-to-head. Request bodies for /api/v1/challenges. Kept out of
// challenges.ts so the app's duel screens don't pull zod just to read a constant.
import { z } from "zod";
import { MESSAGE_MAX, SHARE_TOKEN_PATTERN, STAKE_CAP, STAKE_MIN } from "./challenges";
import { HANDLE_PATTERN } from "./handles";

const sig = z
  .string()
  .min(64)
  .max(100)
  .regex(/^[1-9A-HJ-NP-Za-km-z]+$/);
const handle = z.string().regex(HANDLE_PATTERN);
export const challengeId = z.string().regex(SHARE_TOKEN_PATTERN);

/** The unsigned transaction for one duel step. */
export const txPrepareBody = z.discriminatedUnion("step", [
  z.object({
    step: z.literal("create"),
    pool: z.string().min(32).max(44),
    roundId: z.number().int().nonnegative(),
    /** Whole play-USDC. */
    stake: z.number().int().min(STAKE_MIN).max(STAKE_CAP),
    opponent: handle.optional(),
    /** u64 as a decimal string; the Worker picks one when missing. */
    duelId: z
      .string()
      .regex(/^\d{1,19}$/)
      .optional(),
  }),
  z.object({ step: z.literal("accept"), id: challengeId }),
  z.object({ step: z.literal("link"), id: challengeId, picks: z.number().int().min(0).max(31) }),
  z.object({ step: z.literal("cancel"), id: challengeId }),
]);
export type TxPrepareBody = z.infer<typeof txPrepareBody>;

export const txRelayBody = z.object({ tx: z.string().min(100).max(4_000) });

/** After the create transaction landed: store the challenge. `duel` is the address /tx/prepare returned. */
export const createChallengeBody = z.object({
  duel: z.string().min(32).max(44),
  txSig: sig.optional(),
  opponent: handle.optional(),
  message: z.string().trim().max(MESSAGE_MAX).optional(),
  parentId: challengeId.optional(),
});
export type CreateChallengeBody = z.infer<typeof createChallengeBody>;

export const listQuery = z.object({
  mine: z.enum(["1"]).optional(),
  status: z.string().max(40).optional(),
  cursor: z.string().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
