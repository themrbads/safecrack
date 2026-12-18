// The public vault snapshot for /watch/:target (ADR 0025). No session, no wallet: counts only.
import type { SpectateSnapshot } from "@safecrack/shared/spectate";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export class SpectateError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function fetchSnapshot(target: string): Promise<SpectateSnapshot> {
  const base = accountBase(API);
  if (!base) throw new SpectateError("Watching needs the Safecrack server", 0);
  const r = await fetch(`${base}/spectate/${encodeURIComponent(target)}`);
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new SpectateError(errorText(j, r.status), r.status);
  return j as SpectateSnapshot;
}
