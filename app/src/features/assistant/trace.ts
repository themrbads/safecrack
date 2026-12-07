// The recorded example behind /assistant/how-it-works (workstream: analytics-data).
// It uses the fixture player, never a real one, and holds no prompts, answers or keys from live
// traffic. Replace it with a real recording once the assistant is live on staging.

export interface Trace {
  question: string;
  bucket: string;
  system: string[];
  toolCall: { name: string; args: Record<string, string | number> };
  toolResult: Record<string, string | number | string[]>;
  answer: string;
  /** What the model wrote when it got a number wrong, so the validator has something to catch. */
  badAnswer: string;
  /** The answer the app sends instead when the validator rejects the model. */
  fallback: string;
  neurons: number;
  dailyCap: number;
}

export const TRACE: Trace = {
  question: "How did I do in my last vault?",
  bucket: "my_stats",
  system: [
    "You explain Safecrack results to a player.",
    "Use only numbers that the tools returned. Say where each number came from.",
    "Never predict a result and never promise a win. If the tools don't answer, say you can't tell.",
  ],
  toolCall: { name: "get_my_vault_result", args: { player: "fixture-player", vault: "latest" } },
  toolResult: {
    vault: 4182,
    calls_right: 3,
    calls_total: 5,
    tickets_in_vault: 8,
    pot_play_usdc: "40.00",
    perfect_tickets: 0,
    rolled_over: "yes",
  },
  answer: "In vault 4182 you got 3 of 5 calls right. Nobody had all five, so the 40.00 play-USDC pot rolled over to the next vault.",
  badAnswer: "In vault 4182 you got 4 of 5 calls right. Nobody had all five, so the 40.00 play-USDC pot rolled over to the next vault.",
  fallback: "Vault 4182: 3 of 5 calls right. Nobody had all five, so the pot rolled over.",
  neurons: 410,
  dailyCap: 10000,
};

/** Every number in a sentence, as written. */
export const numbersIn = (text: string): string[] => text.match(/\d+(?:\.\d+)?/g) ?? [];

/** The validator in one line: every number written as digits in the answer must be one a tool returned. */
export function isGrounded(answer: string, result: Trace["toolResult"]): boolean {
  const allowed = new Set(
    Object.values(result)
      .flatMap((v) => (Array.isArray(v) ? v : [String(v)]))
      .flatMap((v) => numbersIn(String(v))),
  );
  return numbersIn(answer).every((n) => allowed.has(n));
}
