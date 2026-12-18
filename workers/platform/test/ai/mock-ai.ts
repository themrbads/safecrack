// A scripted stand-in for the Workers AI binding. Tests never reach Cloudflare: the binding is
// remote-only and needs a logged-in account. Each call to run() takes the next scripted reply.
import type { Env } from "../../src/lib/env";

export type Scripted =
  | {
      text?: string;
      toolCalls?: { name: string; arguments: Record<string, unknown> }[];
      inTok?: number;
      outTok?: number;
      shape?: "openai" | "legacy";
    }
  | { error: string };

export interface MockAi {
  run: (model: string, input: Record<string, unknown>) => Promise<unknown>;
  calls: { model: string; input: Record<string, unknown> }[];
}

export function mockAi(script: Scripted[] | ((n: number) => Scripted)): MockAi {
  const calls: MockAi["calls"] = [];
  return {
    calls,
    async run(model, input) {
      const n = calls.push({ model, input }) - 1;
      const s =
        typeof script === "function"
          ? script(n)
          : (script[Math.min(n, script.length - 1)] as Scripted);
      if ("error" in s) throw new Error(s.error);
      const usage = { prompt_tokens: s.inTok ?? 600, completion_tokens: s.outTok ?? 80 };
      const calls_ = (s.toolCalls ?? []).map((c, i) => ({
        id: `c${n}_${i}`,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.arguments) },
      }));
      if (s.shape === "legacy") {
        return {
          response: s.text ?? "",
          tool_calls: calls_.map((c) => ({
            name: c.function.name,
            arguments: JSON.parse(c.function.arguments),
          })),
          usage,
        };
      }
      return {
        id: "x",
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: s.text ?? "",
              tool_calls: calls_.length ? calls_ : undefined,
            },
          },
        ],
        usage,
      };
    },
  };
}

/** A copy of `base` with the AI binding replaced (the real binding is remote-only). */
export function withAi<T extends object>(
  base: T,
  ai: MockAi | undefined,
  extra: Partial<Env> = {},
): Env {
  const e = Object.create(base) as Record<string, unknown>;
  const own = (k: string, value: unknown) =>
    Object.defineProperty(e, k, { value, enumerable: true, writable: true, configurable: true });
  own("AI", ai);
  for (const [k, v] of Object.entries(extra)) own(k, v);
  return e as unknown as Env;
}
