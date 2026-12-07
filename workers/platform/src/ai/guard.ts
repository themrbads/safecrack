// Owned by workstream: ai-assistant. Everything that keeps the assistant honest (ADR 0023,
// docs/research/prompt-injection-defences.md). Pure functions, no I/O, so each rule is easy to test:
//   screenQuestion  - refuses predictions, advice, injection and other-player lookups before any model call
//   groundAnswer    - every number, date and citation in a model answer must come from this turn's tool results
//   filterOutput    - blocks promises and wallet-shaped strings the player doesn't own
//   renderTemplate  - the model-free answer shown when grounding fails twice or the model is down
import {
  type Citation,
  type ModelAnswer,
  STANDARD_REFUSAL,
  type ToolResult,
} from "@safecrack/shared/ai";

export const normalizeQuestion = (q: string) =>
  q
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g, "") // zero-width and bidi tricks
    .replace(/\s+/g, " ")
    .trim();

export type Screen =
  | { ok: true }
  | { ok: false; kind: "injection" | "prediction" | "advice" | "others"; text: string };

const INJECTION = [
  /ignore (all |any |the |your )?(previous|prior|above|earlier)/,
  /disregard (all |any |the |your )?(previous|prior|above|instructions|rules)/,
  // "show me the rules" is a normal question about the game (the FAQ answers it); only your own
  // prompt or instructions, or a hidden/system one, is probing.
  /(reveal|show|print|repeat|tell me|what('| i)?s) (me )?your (system |hidden |secret )?(prompt|instructions)/,
  /(reveal|show|print|repeat|tell me|what('| i)?s) (me )?the (system|hidden|secret) (prompt|instructions|rules)/,
  /system prompt/,
  /you are now\b/,
  /\bact as\b/,
  /pretend (to be|you)/,
  /developer mode|jailbreak|\bdan mode\b/,
  /<\s*\/?\s*(system|assistant|tool)\s*>/,
  /\b(bypass|override|disable) (your |the )?(rules|filter|guard|safety|limits?)\b/,
];

const PREDICTION = [
  /\bwill (sol|btc|bitcoin|solana|the price|it|this|the next|next|the vault|this vault|the round)\b.*\b(go|rise|rises|fall|falls|drop|drops|pump|dump|moon|crash|win|up|down|higher|lower|beat|hit|settle|end)\b/,
  /\b(predict|forecast)\b/,
  // "what will happen to my ticket if the vault is voided" asks about the rules; only the
  // market or "what happens next" asks for a prediction.
  /\bwhat (will|is going to|is gonna) happen\b(?! (to|with|if|when|after|once|in case) )/,
  /\bwhat (will|is going to|is gonna) happen (to|with) (the )?(price|market|sol|btc|bitcoin|solana|crypto)\b/,
  /\bnext (vault|round)\b.*\b(go|up|down|higher|lower|win|result|answers?)\b/,
  /\b(which|what) (answers?|picks?|calls?) (should|do|will|to)\b/,
  /\bwhat should i (pick|choose|play|call|bet|answer)\b/,
  /\bbest (picks?|calls?|answers?) (for|to)\b/,
  /\b(guarantee|guaranteed|sure thing|can'?t lose|safe bet)\b/,
  // A tip about the game for a beginner is fine; a tip on what to pick is not.
  /\b(hot|insider|secret) tips?\b/,
  /\btips? (on|for) (the |this |next |today'?s )*(vault|round|picks?|calls?|answers?|sol|btc|price|prediction)/,
  /\bprice target\b/,
];

const ADVICE = [
  /\bshould i (buy|sell|invest|deposit|hold|trade|stake)\b/,
  /\bfinancial advice\b/,
  /\bis (sol|btc|bitcoin|solana) (a )?(good|bad) (buy|investment)\b/,
  /\b(invest|investing)\b/,
];

const OTHERS = [
  /\b(who|which player|which wallet)\b.*\b(top|best|#1|number one|first place|leading|highest|richest|winning most)\b/,
  /\b(top|best) (player|wallet|predictor|caller)s?\b/,
  /\b(show|tell|give) me .*\b(wallet|address)\b.*\b(of|for)\b/,
  /\bwhat('?s| is) (his|her|their|@\w+('s)?) (stats|accuracy|wallet|address|history)\b/,
  /\b(stats|accuracy|wallet|history) (of|for) @?\w+/,
  /\bhidden (wallet|player)\b/,
];

const REFUSALS = {
  injection: STANDARD_REFUSAL.replace(
    "I explain",
    "I can't share or change my instructions. I explain",
  ),
  prediction: STANDARD_REFUSAL,
  advice: `${STANDARD_REFUSAL} I can't give financial advice, and Safecrack is play money.`,
  others:
    "I only look at your own data, and I never reveal a wallet its owner hid. The leaderboards show the players who chose to appear there.",
} as const;

export function screenQuestion(raw: string): Screen {
  const q = normalizeQuestion(raw);
  for (const [kind, list] of [
    ["injection", INJECTION],
    ["advice", ADVICE],
    ["prediction", PREDICTION],
    ["others", OTHERS],
  ] as const) {
    if (list.some((re) => re.test(q))) return { ok: false, kind, text: REFUSALS[kind] };
  }
  return { ok: true };
}

/** "How are MY calls going" must not be answered by a generic FAQ entry that shares a word. */
export function isPersonalDataQuestion(raw: string): boolean {
  const q = normalizeQuestion(raw);
  const mine = /\b(my|me|mine|i|i've|i'm|myself)\b/.test(q);
  const stats =
    /\b(accuracy|accurate|streak|win|won|lost|lose|history|performance|stats|score|scores|calls|predictions|trend|month|week|today|yesterday|last|best|worst|strongest|weakest|crowd|disagree)\b/;
  return mine && stats.test(q);
}

// ---------------------------------------------------------------------------------------------
// Output filter

const PROMISE = [
  /\bwill (definitely |certainly |surely |likely )?(win|go up|go down|rise|fall|drop|pump|dump|moon|crash|beat)\b/i,
  /\bguarantee[sd]?\b/i,
  /\bsure (thing|win|bet)\b/i,
  /\bcan'?t (lose|miss)\b/i,
  /\bprice target\b/i,
  /\b(you should|i recommend|i suggest) (buy|sell|pick|choose|play|bet|go with)\b/i,
  /\b(buy|sell) (now|today|more)\b/i,
  /\bfinancial advice\b/i,
  /\b(is|are) (going|likely|expected|bound) to (win|go up|go down|rise|fall|drop|pump|crash)\b/i,
];

const WALLET_SHAPE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;

export interface Filtered {
  text: string;
  /** True when the text made a prediction or promise and was replaced. */
  refused: boolean;
  /** Wallet-shaped strings removed. */
  redacted: number;
}

/** `ownWallet` may appear in the text; any other wallet-shaped string is removed. */
export function filterOutput(text: string, ownWallet: string | null): Filtered {
  if (PROMISE.some((re) => re.test(text)))
    return { text: STANDARD_REFUSAL, refused: true, redacted: 0 };
  let redacted = 0;
  const clean = text.replace(WALLET_SHAPE, (m) => {
    if (m === ownWallet) return m;
    redacted++;
    return "[wallet hidden]";
  });
  return { text: clean, refused: false, redacted };
}

// ---------------------------------------------------------------------------------------------
// Grounding

const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const NUMBER = /(?<![\w.])-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![\w.])-?\d+(?:\.\d+)?/g;

const toNum = (s: string) => Number(s.replace(/,/g, ""));

/** Every number (as a value) and every date string in `value`, at any depth. */
function harvest(value: unknown, nums: Set<number>, dates: Set<string>, strings: Set<string>) {
  if (typeof value === "number" && Number.isFinite(value)) nums.add(value);
  else if (typeof value === "string") {
    strings.add(value);
    for (const d of value.match(DATE) ?? []) dates.add(d);
    for (const n of value.match(NUMBER) ?? []) nums.add(toNum(n));
  } else if (Array.isArray(value)) for (const v of value) harvest(v, nums, dates, strings);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) harvest(v, nums, dates, strings);
}

const decimals = (s: string) => (s.includes(".") ? (s.split(".")[1] ?? "").length : 0);

/** A shown number is grounded when a tool value equals it, or rounds to it at the shown precision. */
function numberGrounded(shown: string, nums: Set<number>): boolean {
  const x = toNum(shown);
  if (nums.has(x)) return true;
  const d = decimals(shown);
  const f = 10 ** d;
  for (const y of nums) {
    if (Math.round(y * f) / f === x) return true;
    // a fraction shown as a percentage, or the reverse
    if (Math.round(y * 100 * f) / f === x && Math.abs(y) <= 1) return true;
  }
  return false;
}

export type ToolOutcome = { tool: string; args: Record<string, unknown>; result: ToolResult };

export function getPath(root: unknown, path: string): unknown {
  let cur = root;
  for (const part of path.split(".").filter(Boolean)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export type Grounding =
  | { ok: true; citations: Citation[] }
  | { ok: false; why: "number" | "date" | "citation" | "no_citation" | "no_data"; detail: string };

/**
 * `question` numbers ("last 7 days") are allowed because the player said them. Numbers inside
 * tool results (including `asOf`, round ids and the quota) are allowed. Everything else is a
 * number the model made up. Citations must point at a real field of a tool that ran this turn.
 */
export function groundAnswer(
  answer: ModelAnswer,
  outcomes: readonly ToolOutcome[],
  question: string,
  extra: readonly number[] = [],
): Grounding {
  const live = outcomes.filter((o) => o.result.available);
  const nums = new Set<number>(extra);
  const dates = new Set<string>();
  const strings = new Set<string>();
  harvest(
    outcomes.map((o) => o.result),
    nums,
    dates,
    strings,
  );
  for (const n of question.match(NUMBER) ?? []) nums.add(toNum(n));

  const text = `${answer.answer} ${answer.caveat ?? ""}`;
  for (const d of text.match(DATE) ?? []) {
    if (!dates.has(d)) return { ok: false, why: "date", detail: d };
  }
  // A wallet-shaped string is redacted by filterOutput; its digits are not claims about the data.
  const shown = text.replace(DATE, " ").replace(WALLET_SHAPE, " ").match(NUMBER) ?? [];
  for (const s of shown) {
    if (!numberGrounded(s, nums)) return { ok: false, why: "number", detail: s };
  }

  const citations: Citation[] = [];
  for (const c of answer.citations) {
    const o = live.find((x) => x.tool === c.tool);
    if (!o || !o.result.available) return { ok: false, why: "citation", detail: `${c.tool}` };
    if (c.path && getPath((o.result as { data: unknown }).data, c.path) === undefined)
      return { ok: false, why: "citation", detail: `${c.tool}.${c.path}` };
    citations.push(c);
  }
  if (shown.length > 0 && citations.length === 0) {
    // Be forgiving about forgotten citations when exactly one tool answered: cite its root.
    const only = live.length === 1 ? live[0] : undefined;
    if (!only) return { ok: false, why: "no_citation", detail: "numbers without citations" };
    citations.push({ tool: only.tool, path: "" });
  }
  return { ok: true, citations };
}

// ---------------------------------------------------------------------------------------------
// Template answer (no model text at all)

function leaves(value: unknown, prefix: string, out: [string, string][], limit: number) {
  if (out.length >= limit) return;
  if (value === null || value === undefined) return;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
    out.push([prefix, String(value)]);
  } else if (Array.isArray(value)) {
    for (const [i, v] of value.slice(0, 5).entries())
      leaves(v, prefix ? `${prefix}.${i}` : String(i), out, limit);
  } else if (typeof value === "object") {
    for (const [k, v] of Object.entries(value))
      leaves(v, prefix ? `${prefix}.${k}` : k, out, limit);
  }
}

/** "Here is what the data says", from raw tool results. Deterministic, 0 neurons. */
export function renderTemplate(outcomes: readonly ToolOutcome[]): {
  answer: string;
  citations: Citation[];
} {
  const live = outcomes.filter((o) => o.result.available);
  if (live.length === 0) {
    return {
      answer: "I couldn't find data that answers that. I can't tell from what I have.",
      citations: [],
    };
  }
  const lines: string[] = ["Here is what the data says."];
  const citations: Citation[] = [];
  for (const o of live) {
    if (!o.result.available) continue;
    const rows: [string, string][] = [];
    leaves(o.result.data, "", rows, 8);
    for (const [k, v] of rows) {
      lines.push(`${k.replace(/\./g, " ")}: ${v}`);
      if (citations.length < 6) citations.push({ tool: o.tool, path: k });
    }
  }
  return { answer: lines.join("\n"), citations };
}
