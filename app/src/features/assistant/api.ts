// Assistant calls to the Worker's /api/v1/assistant (workstream: ai-assistant). Same-origin cookie
// session, like lib/auth. Shapes come from @safecrack/shared/ai. Nothing is stored on the server
// except a per-day question count; the conversation stays in this tab (sessionStorage).

import type { AssistantAnswer } from "@safecrack/shared/ai";
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";
import { getHumanToken, humanCheckOn } from "../../lib/turnstile";

export const base = () => accountBase(API);

export interface AskReply extends AssistantAnswer {
  /** Unix seconds when today's allowance resets (00:00 UTC). */
  resetsAt: number;
}

export interface AssistantStatus {
  enabled: boolean;
  signedIn: boolean;
  quota: { used: number; limit: number };
  /** True when today's shared AI budget is spent: only the rules answers work. */
  resting: boolean;
  resetsAt: number;
  questionChars: number;
}

export class AssistantError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function send<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const b = base();
  if (!b) throw new AssistantError("The assistant needs the Safecrack server, which this build doesn't use.", 0);
  let r: Response;
  try {
    r = await fetch(`${b}/assistant${path}`, {
      method,
      credentials: "include",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new AssistantError("Couldn't reach the server. Check your connection and try again.", 0);
  }
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new AssistantError(errorText(j, r.status), r.status);
  return j as T;
}

export const assistantApi = {
  status: () => send<AssistantStatus>("GET", "/status"),
  /**
   * A signed-in player asks straight away. A visitor's question may reach the model, so the Worker
   * wants a human-check token for the "assistant" action (only when this build has the check on).
   */
  ask: async (question: string, visitor = false) => {
    let turnstile: string | undefined;
    if (visitor && humanCheckOn()) {
      try {
        turnstile = await getHumanToken("assistant");
      } catch (e) {
        throw new AssistantError(e instanceof Error ? e.message : "The human check didn't finish.", 403);
      }
    }
    return send<AskReply>("POST", "/ask", turnstile ? { question, turnstile } : { question });
  },
};

/** What to tell the player when a call is refused. */
export function failureText(e: unknown): string {
  if (e instanceof AssistantError) {
    if (e.status === 404) return "The assistant isn't switched on here yet.";
    if (e.status === 403) return "Sign in on the You tab to ask more. Questions about how the game works are answered without signing in.";
    if (e.status === 429) return "Give the assistant a moment between questions.";
    if (e.status === 0) return e.message;
  }
  return "The assistant can't answer right now. Try again in a minute, or ask how the game works.";
}
