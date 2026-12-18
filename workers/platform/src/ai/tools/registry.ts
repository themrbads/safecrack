// Owned by workstream: ai-assistant. The tool registry: the only way the model gets facts.
// A tool is a name, a zod schema for its arguments and a function. The wallet is NEVER an
// argument: it comes from `ctx`, which the route fills from the session, so a prompt can't ask
// about someone else. Unknown arguments (a "wallet" the model made up) are stripped by zod.
import type { AiToolSpec, ToolResult } from "@safecrack/shared/ai";
import { z } from "zod";
import type { Env } from "../../lib/env";
import { log } from "../../lib/log";

export interface ToolContext {
  env: Env;
  /** The signed-in wallet, or null for a visitor. Tools that need one answer `signed_out`. */
  wallet: string | null;
  /** Unix seconds, fixed per question so every tool answers "as of" the same moment. */
  now: number;
  /** Per-question scratch space: tools share one read of a wallet's tickets through it. */
  memo?: Map<string, unknown>;
}

/** Run `load` once per question for `key` (tools that need the same rows share one read). */
export async function memoOf<T>(ctx: ToolContext, key: string, load: () => Promise<T>): Promise<T> {
  const memo = ctx.memo;
  if (!memo) return load();
  if (!memo.has(key)) memo.set(key, load());
  return memo.get(key) as Promise<T>;
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  /** One or two sentences for the model: what it returns and when to call it. */
  description: string;
  /** Arguments. Plain object schema, no `wallet` key. */
  args: S;
  run(ctx: ToolContext, args: z.output<S>): Promise<ToolResult>;
}

const tools = new Map<string, ToolDef>();

/** Register at module load. Registering the same name again replaces it (tests, hot reload). */
export function registerTool<S extends z.ZodType>(def: ToolDef<S>): void {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(def.name)) throw new Error(`bad tool name ${def.name}`);
  if ("wallet" in ((def.args as unknown as { shape?: object }).shape ?? {})) {
    throw new Error(`tool ${def.name}: wallet must not be an argument`);
  }
  tools.set(def.name, def as unknown as ToolDef);
}

export const getTool = (name: string) => tools.get(name);
export const toolNames = () => [...tools.keys()];

/** The model-facing specs for `names` (default: all), with JSON Schema made from the zod args. */
export function toolSpecs(names?: readonly string[]): AiToolSpec[] {
  const out: AiToolSpec[] = [];
  for (const [name, def] of tools) {
    if (names && !names.includes(name)) continue;
    const { $schema: _s, ...parameters } = z.toJSONSchema(def.args) as Record<string, unknown>;
    out.push({ name, description: def.description, parameters });
  }
  return out;
}

/**
 * Validate the model's arguments and run the tool. Never throws: a bad call, an unknown tool or a
 * failing read all come back as `available: false`, which the model reads as "no data".
 */
export async function executeTool(
  ctx: ToolContext,
  name: string,
  rawArgs: unknown,
): Promise<ToolResult> {
  const def = tools.get(name);
  if (!def) return { available: false, source: name, reason: "unknown_tool" };
  const parsed = def.args.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      available: false,
      source: name,
      reason: `bad_arguments: ${parsed.error.issues
        .map((i) => `${i.path.join(".")} ${i.message}`)
        .join("; ")
        .slice(0, 160)}`,
    };
  }
  try {
    return await def.run(ctx, parsed.data);
  } catch (e) {
    log("error", "ai tool failed", { tool: name, error: String(e) });
    return { available: false, source: name, reason: "tool_error" };
  }
}

export function clearToolsForTests(): void {
  tools.clear();
}
