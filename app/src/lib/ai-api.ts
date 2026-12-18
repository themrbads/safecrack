// Calls to the cached AI summary routes (workstream: ai-market-community). Every route answers 404
// while its Worker flag is off, so callers treat 404 (and a build with no Worker) as "not there".
import { API, errorText } from "./api";
import { accountBase } from "./auth";

export class AiApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
  /** The feature is off or this build has no Worker: show nothing. */
  get absent() {
    return this.status === 404 || this.status === 0;
  }
}

export async function aiReq<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = accountBase(API);
  if (!base) throw new AiApiError("This needs the Safecrack server, which this build doesn't use", 0);
  const r = await fetch(base + path, {
    method,
    credentials: "include",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new AiApiError(errorText(j, r.status), r.status);
  return j as T;
}

/** react-query retry rule: one retry for a real failure, none when the feature is simply off. */
export const retryUnlessAbsent = (n: number, e: unknown) => !(e instanceof AiApiError && (e.absent || e.status === 429)) && n < 1;
