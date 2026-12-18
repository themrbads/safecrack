/**
 * Versioned rules and onboarding text for the assistant (roadmap 7.1.05, 7.1.06). Owned by
 * workstream: ai-assistant. The `get_rules` tool returns these; the FAQ matcher answers from them
 * without any AI call. Every sentence is a fact from the README and ADRs: change the game, change
 * this file and bump RULES_TEXT_VERSION.
 */

export const RULES_TEXT_VERSION = "rules@v1";

export const RULE_TOPICS = [
  "vault",
  "tickets",
  "rollover",
  "tail",
  "starter",
  "wallet",
  "void",
  "modes",
] as const;
export type RuleTopic = (typeof RULE_TOPICS)[number];

export interface RuleEntry {
  topic: RuleTopic;
  title: string;
  /** Short sentences, each a plain fact. The model may quote them; the validator treats them as data. */
  facts: string[];
}

export const RULES: Record<RuleTopic, RuleEntry> = {
  vault: {
    topic: "vault",
    title: "How a vault works",
    facts: [
      "A new vault opens every 15 minutes.",
      "Each vault asks five yes or no calls about SOL and BTC, for example whether SOL beats BTC.",
      "A ticket is your five picks. You choose yes or no on each call.",
      "When the vault ends, the answers come from Pyth price feeds, not from us.",
      "Everything is play money on Solana devnet. There is no real-money betting.",
    ],
  },
  tickets: {
    topic: "tickets",
    title: "Tickets and the pot",
    facts: [
      "A ticket costs 5 play-USDC.",
      "Tickets that get all five calls right split the pot.",
      "There is no house cut on the pot.",
      "A ticket's score is how many of its five calls were right.",
    ],
  },
  rollover: {
    topic: "rollover",
    title: "Rollover",
    facts: [
      "If nobody gets all five calls right, the whole pot rolls into the next vault.",
      "After 8 vaults in a row with no perfect ticket, a safety valve pays the vault's best score.",
    ],
  },
  tail: {
    topic: "tail",
    title: "Tailing a ticket",
    facts: [
      "You can tail someone else's ticket in one tap and buy the same picks.",
      "If a tail wins, the original poster gets 5% of its share.",
    ],
  },
  starter: {
    topic: "starter",
    title: "Starter vaults",
    facts: [
      "A starter vault has three calls instead of five, with hints.",
      "It is a good place to learn how the calls work.",
    ],
  },
  wallet: {
    topic: "wallet",
    title: "Wallet and getting started",
    facts: [
      "The app makes a throwaway wallet in your browser, so you don't need a wallet app or SOL.",
      "A new wallet gets 50 play-USDC on its first visit, enough for five calls and a ticket straight away.",
      "The server pays the network fees.",
      "You can connect your own wallet and sign in to keep a profile and history.",
    ],
  },
  void: {
    topic: "void",
    title: "When a vault is voided",
    facts: [
      "If a price never arrives inside its window, the vault can be voided.",
      "In a voided vault every ticket gets its stake back and the pot is left untouched.",
    ],
  },
  modes: {
    topic: "modes",
    title: "Vault types",
    facts: [
      "The classic vault has five calls on SOL and BTC every 15 minutes.",
      "Special vaults include SOL only, BTC only, hard, starter, weekend, event and community vaults.",
    ],
  },
};

export interface FaqEntry {
  id: string;
  topic: RuleTopic;
  /** Lowercase words. An entry matches when ALL words of any one group appear in the question. */
  triggers: string[][];
  answer: string;
}

/** The answer for the free (0 neuron) path. Keep each one under 300 characters. */
export const FAQ: FaqEntry[] = [
  {
    id: "how-vault-works",
    topic: "vault",
    triggers: [
      ["how", "vault"],
      ["what", "vault"],
      ["how", "game", "work"],
      ["how", "play"],
      ["explain", "game"],
      ["rule"],
    ],
    answer:
      "A new vault opens every 15 minutes with five yes or no calls about SOL and BTC. You pick yes or no on each, buy a ticket for 5 play-USDC, and tickets that get all five right split the pot. It is play money on devnet.",
  },
  {
    id: "ticket-cost",
    topic: "tickets",
    triggers: [
      ["ticket", "cost"],
      ["ticket", "price"],
      ["how", "much", "ticket"],
    ],
    answer: "A ticket costs 5 play-USDC. It holds your five picks for one vault.",
  },
  {
    id: "what-is-pot",
    topic: "tickets",
    triggers: [
      ["what", "pot"],
      ["how", "pot", "paid"],
      ["who", "gets", "pot"],
      ["pot", "split"],
    ],
    answer:
      "The pot is all the tickets' stakes plus anything rolled over. Tickets that get all five calls right split it. There is no house cut on the pot.",
  },
  {
    id: "rollover",
    topic: "rollover",
    triggers: [
      ["rollover"],
      ["roll", "over"],
      ["pot", "roll", "over"],
      ["nobody", "wins"],
      ["nobody", "wins", "pot"],
      ["no", "perfect"],
      ["carry"],
    ],
    answer:
      "If nobody gets all five right, the whole pot rolls into the next vault. After 8 vaults in a row with no perfect ticket, a safety valve pays the vault's best score.",
  },
  {
    id: "tail",
    topic: "tail",
    triggers: [["tail"], ["copy", "ticket"], ["copy", "picks"]],
    answer:
      "Tailing buys the same picks as someone else's ticket in one tap. If the tail wins, the original poster gets 5% of its share.",
  },
  {
    id: "starter",
    topic: "starter",
    triggers: [["beginner"], ["starter"], ["practice"], ["learn", "play"], ["new", "player"]],
    answer:
      "A starter vault has three calls instead of five, with hints, so you can learn how the calls work. Everything is play money on devnet.",
  },
  {
    id: "wallet",
    topic: "wallet",
    triggers: [
      ["wallet"],
      ["connect", "phantom"],
      ["need", "sol"],
      ["how", "start"],
      ["sign", "up"],
      ["get", "started"],
    ],
    answer:
      "You don't need a wallet app or SOL. The app makes a throwaway wallet in your browser and gives it 50 play-USDC on the first visit. The server pays network fees. Connect your own wallet any time to keep a profile.",
  },
  {
    id: "void",
    topic: "void",
    triggers: [
      ["void"],
      ["voided"],
      ["ticket", "voided", "vault"],
      ["refund"],
      ["price", "never", "arrived"],
      ["round", "cancelled"],
    ],
    answer:
      "If a price never arrives inside its window, the vault can be voided. Every ticket then gets its stake back and the pot is left untouched.",
  },
  {
    id: "real-money",
    topic: "vault",
    triggers: [["real", "money"], ["devnet"], ["play", "money"], ["free", "play"]],
    answer: "It is play money on Solana devnet. There is no real-money betting.",
  },
  {
    id: "who-decides",
    topic: "vault",
    triggers: [["who", "decides"], ["how", "results"], ["oracle"], ["pyth"], ["how", "settled"]],
    answer:
      "Results come from Pyth price feeds, read by the program when the vault ends. Anyone can check the settlement on chain.",
  },
  {
    id: "modes",
    topic: "modes",
    triggers: [["mode"], ["modes"], ["special", "vault"], ["hard", "vault"], ["weekend"]],
    answer:
      "The classic vault has five calls on SOL and BTC every 15 minutes. Special vaults include SOL only, BTC only, hard, starter, weekend, event and community vaults.",
  },
];

/** Best FAQ entry for a question, or null. A longer matching trigger group wins. */
export function matchFaq(question: string): FaqEntry | null {
  const words = new Set(
    question
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      // light stemming: "tickets" -> "ticket", "modes" -> "mode"
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
      .filter(Boolean),
  );
  let best: { entry: FaqEntry; score: number } | null = null;
  for (const entry of FAQ) {
    for (const group of entry.triggers) {
      if (group.every((w) => words.has(w) || words.has(w.replace(/s$/, "")))) {
        if (!best || group.length > best.score) best = { entry, score: group.length };
      }
    }
  }
  return best?.entry ?? null;
}
