// TODO(notify-stub): delete this file and import { notify } from "../notifications/notify" once
// the notifications contract merges. Same signature as wave3-contracts.md section 2.
import type { Env } from "../lib/env";

export interface NotifyInput {
  kind: "moderation_notice" | "appeal_result";
  to: string;
  actor?: string;
  ref?: { type: string; id: string };
  dedupeKey: string;
  groupKey?: string;
  data?: Record<string, unknown>;
}

export async function notify(_env: Env, _input: NotifyInput): Promise<void> {}
