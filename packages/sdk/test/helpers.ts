import type { FetchLike } from "../src/http.js";

export interface Call {
  url: string;
  headers: Record<string, string>;
}
type Reply = Response | Error | ((call: Call) => Response | Promise<Response>);

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const apiError = (status: number, code: string, headers: Record<string, string> = {}) =>
  json({ error: { code, message: `${code} happened`, requestId: "req_1" } }, status, headers);

/** A fetch that answers from a queue (the last reply repeats) and records every call. */
export function mockFetch(...replies: Reply[]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  let i = 0;
  const fetch: FetchLike = async (url, init) => {
    const call = { url, headers: { ...(init?.headers as Record<string, string>) } };
    calls.push(call);
    const r = replies[Math.min(i++, replies.length - 1)];
    if (!r) throw new Error("no reply queued");
    if (r instanceof Error) throw r;
    return typeof r === "function" ? r(call) : r.clone();
  };
  return { fetch, calls };
}

/** Options that make retries instant and recorded. */
export function fastRetry() {
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
  };
}
