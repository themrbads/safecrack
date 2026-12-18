// Owned by workstream: public-api. Sample data for the sandbox: an sk_test_ key answers every
// public route from here, so a developer can build against realistic answers with no real data
// and no risk. Fixed values only: the same call always returns the same body. Nothing here is a
// real wallet, round or signature: the addresses are hashes of a label, valid in shape only.
import type { z } from "zod";
import { picksPattern, recompute, VERIFY_HOW, type PublicVerify } from "./public-verify";
import type {
  PublicPerson,
  PublicVault,
  PublicVaultDetail,
  zBoard,
  zCommunityDetail,
  zProfile,
  zStats,
  zTournamentDetail,
  zVaultCrowd,
  zVaultResult,
} from "./public-api";

const POOL = "DfzLdCjn8jFGZG5cHCp8sNtTj2z1ATHSy487mF4qVrNo";
const QUESTIONS = [
  { n: 1, label: "SOL ends higher", asset: "SOL" },
  { n: 2, label: "BTC ends higher", asset: "BTC" },
  { n: 3, label: "SOL beats BTC", asset: "pair" },
  { n: 4, label: "SOL moves more than 0.17%", asset: "SOL" },
  { n: 5, label: "BTC moves more than 0.13%", asset: "BTC" },
];

/** 2026-12-01 12:00 UTC. Sandbox rounds sit at fixed times so the data never changes. */
const T = 1_795_000_000;

export const SANDBOX_VAULTS: PublicVaultDetail[] = [
  {
    address: "FJY8xa755HFA7oHWDUJPmZG7pY7vbgemaSn3xaEdH3p4",
    pool: POOL,
    roundId: "9003",
    mode: "classic",
    status: "active",
    lockTs: T + 900,
    endTs: T + 1_080,
    stake: "5000000",
    tickets: 12,
    questions: QUESTIONS,
    closedAt: null,
    result: null,
    pot: null,
    winners: null,
    prices: [],
  },
  {
    address: "7LdLBku8qMkkKCLZjBddve62iXhoMkBJhwVk9YNcNFEd",
    pool: POOL,
    roundId: "9002",
    mode: "classic",
    status: "settled",
    lockTs: T,
    endTs: T + 180,
    stake: "5000000",
    tickets: 20,
    questions: QUESTIONS,
    closedAt: T + 200,
    result: "YNYYN",
    pot: "100000000",
    winners: 1,
    prices: [
      {
        asset: "SOL",
        start: { price: "15012000000", expo: -8, value: 150.12, publishTs: T },
        end: { price: "15150000000", expo: -8, value: 151.5, publishTs: T + 180 },
        moveBps: 92,
      },
      {
        asset: "BTC",
        start: { price: "9800000000000", expo: -8, value: 98000, publishTs: T },
        end: { price: "9790000000000", expo: -8, value: 97900, publishTs: T + 180 },
        moveBps: -10,
      },
    ],
  },
  {
    address: "H1LkJpojv2siz5hirWtxoXnstBabjUzkiyp3mMH19YbG",
    pool: POOL,
    roundId: "9001",
    mode: "classic",
    status: "void",
    lockTs: T - 900,
    endTs: T - 720,
    stake: "5000000",
    tickets: 3,
    questions: QUESTIONS,
    closedAt: T - 700,
    result: null,
    pot: null,
    winners: null,
    prices: [],
  },
];

export const SANDBOX_UPCOMING: PublicVault = {
  address: null,
  pool: POOL,
  roundId: null,
  mode: "classic",
  status: "upcoming",
  lockTs: T + 1_800,
  endTs: T + 1_980,
  stake: "5000000",
  tickets: 0,
  questions: QUESTIONS,
};

/** The list view of a vault: the detail without the outcome fields. */
export const toListItem = (v: PublicVaultDetail): PublicVault => {
  const { prices, closedAt, result, pot, winners, ...item } = v;
  return item;
};

/** Tickets per pick pattern of the settled sandbox round: 20 tickets, one perfect (YNYYN = 13). */
const SANDBOX_PICK_COUNTS: number[] = Array.from({ length: 32 }, () => 0);
for (const [mask, n] of [
  [0, 5],
  [31, 4],
  [13, 1],
  [3, 6],
  [26, 4],
] as const) {
  SANDBOX_PICK_COUNTS[mask] = n;
}
const SANDBOX_LEGS = [
  { kind: 0, a: 0, b: 0, bps: 0 },
  { kind: 0, a: 1, b: 0, bps: 0 },
  { kind: 1, a: 0, b: 1, bps: 0 },
  { kind: 2, a: 0, b: 0, bps: 17 },
  { kind: 2, a: 1, b: 0, bps: 13 },
];

/** The settlement proof of a sandbox vault, worked out with the same `recompute` a caller runs. */
export const sandboxVerify = (v: PublicVaultDetail): PublicVerify => {
  const settled = v.status === "settled";
  const prices = settled
    ? v.prices.flatMap((p, feed) =>
        (["start", "end"] as const).flatMap((phase) => {
          const pt = p[phase];
          return pt
            ? [
                {
                  feed,
                  asset: p.asset,
                  phase,
                  price: pt.price,
                  expo: pt.expo,
                  publishTs: pt.publishTs,
                  confidenceBps: null,
                  signature: `sandbox-price-${v.roundId}-${feed}-${phase}`,
                  slot: 1_000_000 + feed * 2 + (phase === "end" ? 1 : 0),
                },
              ]
            : [];
        }),
      )
    : [];
  const pot = v.pot === null ? null : BigInt(v.pot);
  const re = settled
    ? recompute({ legs: SANDBOX_LEGS, prices, pickCounts: SANDBOX_PICK_COUNTS, pot })
    : null;
  const onChain = {
    result: v.result,
    winners: v.winners,
    paidScore: settled ? 5 : null,
    share: settled && v.winners ? "100000000" : null,
    pot: v.pot,
  };
  return {
    address: v.address as string,
    roundId: v.roundId,
    status: v.status,
    program: "67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n",
    pool: v.pool,
    settleSignature: settled ? `sandbox-settle-${v.roundId}` : null,
    settleSlot: settled ? 1_000_010 : null,
    closedAt: v.closedAt,
    legs: v.questions.map((q, i) => ({
      n: q.n,
      label: q.label,
      kind: (SANDBOX_LEGS[i] as (typeof SANDBOX_LEGS)[number]).kind,
      feedA: (SANDBOX_LEGS[i] as (typeof SANDBOX_LEGS)[number]).a,
      feedB: (SANDBOX_LEGS[i] as (typeof SANDBOX_LEGS)[number]).b,
      bps: (SANDBOX_LEGS[i] as (typeof SANDBOX_LEGS)[number]).bps,
    })),
    prices,
    picks: SANDBOX_PICK_COUNTS.flatMap((count, mask) =>
      count ? [{ picks: picksPattern(mask), count }] : [],
    ),
    onChain: {
      result: onChain.result,
      winners: onChain.winners,
      paidScore: onChain.paidScore,
      share: onChain.share,
      pot: onChain.pot,
    },
    recomputed: re && {
      result: re.result,
      winners: re.winners,
      paidScore: re.paidScore,
      share: re.share,
    },
    verified: re ? re.result === v.result && re.winners === v.winners : null,
    mismatches: [],
    how: VERIFY_HOW,
  };
};

const LEGS_YES = [14, 6, 11, 9, 3];
export const sandboxCrowd = (v: PublicVaultDetail): z.infer<typeof zVaultCrowd> => ({
  address: v.address as string,
  roundId: v.roundId,
  status: v.status,
  tickets: v.tickets,
  legs: QUESTIONS.map((q, i) => {
    const yes = Math.min(v.tickets, LEGS_YES[i] as number);
    const no = v.tickets - yes;
    return {
      n: q.n,
      yes,
      no,
      yesPct: v.tickets ? Math.round((yes / v.tickets) * 1000) / 10 : null,
      majority: v.tickets ? (yes === no ? "tie" : yes > no ? "yes" : "no") : null,
      consensus: v.tickets > 0 && Math.max(yes, no) / v.tickets >= 0.7,
      majorityRight: null,
    };
  }),
  majorityRight: null,
  calls: null,
  crowdWrong: null,
  curve: [],
});

export const sandboxResult = (v: PublicVaultDetail): z.infer<typeof zVaultResult> => ({
  address: v.address as string,
  roundId: v.roundId,
  status: v.status,
  result: v.result,
  answers: QUESTIONS.map((q, i) => ({
    n: q.n,
    label: q.label,
    answer: v.result ? (v.result[i] === "Y" ? "yes" : "no") : null,
  })),
  pot: v.pot,
  winners: v.winners,
  share: v.winners ? "100000000" : null,
  paidScore: v.status === "settled" ? 5 : null,
  closedAt: v.closedAt,
  prices: v.prices,
});

// ---------------------------------------------------------------------------------------------
// People, boards, communities, tournaments. Handles start with "sandbox_" so nobody mistakes them
// for a real player; the avatars are the preset ids the app draws.

export const SANDBOX_PEOPLE: PublicPerson[] = [
  { handle: "sandbox_ana", displayName: "Ana (sample)", avatar: "ring-3", wallet: null },
  { handle: "sandbox_bo", displayName: "Bo (sample)", avatar: "ring-7", wallet: null },
  { handle: "sandbox_cy", displayName: "Cy (sample)", avatar: "ring-1", wallet: null },
];

const tally = (correct: number, total: number) => ({
  correct,
  total,
  pct: total ? Math.round((correct / total) * 100) : null,
});

export const sandboxProfile = (handle: string): z.infer<typeof zProfile> | null => {
  const person = SANDBOX_PEOPLE.find((p) => p.handle === handle);
  return person
    ? { person, bio: "A sample player for sandbox keys.", createdAt: T - 86_400 * 30 }
    : null;
};

export const sandboxStats = (handle: string): z.infer<typeof zStats> | null => {
  const i = SANDBOX_PEOPLE.findIndex((p) => p.handle === handle);
  if (i < 0) return null;
  const calls = 400 - i * 60;
  const correct = Math.round(calls * (0.62 - i * 0.04));
  return {
    stats: {
      totals: {
        vaults: 80 - i * 10,
        tickets: calls / 5,
        voided: 1,
        calls,
        correct,
        incorrect: calls - correct,
        perfect: 3 - i,
      },
      accuracy: {
        overall: tally(correct, calls),
        wilson: 0.57 - i * 0.04,
        byAsset: { SOL: tally(correct / 2, calls / 2), BTC: tally(correct / 2, calls / 2) },
        byMode: { classic: tally(correct, calls) },
        byCondition: { calm: tally(40, 60), normal: tally(120, 200), wild: tally(70, 140) },
      },
      tendencies: { yes: tally(130, 220), no: tally(correct - 130, calls - 220), yesShare: 55 },
      streak: { current: 2, best: 9 - i },
      participation: { firstPlayedAt: T - 86_400 * 30, lastPlayedAt: T - 3600, activeWeeks: 5 },
      weekly: [
        { week: "2026-W47", ...tally(60, 100) },
        { week: "2026-W48", ...tally(66, 100) },
      ],
    },
    updatedAt: T,
  };
};

export const sandboxBoard = (board: string, metric: string): z.infer<typeof zBoard> => ({
  board,
  period: {
    key: "week:2026-11-30",
    kind: "week",
    start: 1_795_000_000 - 4 * 86_400,
    end: 1_795_000_000 + 3 * 86_400,
  },
  metric,
  minCalls: 50,
  computedAt: T,
  stale: false,
  totals: { players: 3, eligible: 3, tickets: 150, calls: 750, correct: 450, accuracy: 0.6 },
  data: SANDBOX_PEOPLE.map((person, i) => ({
    rank: i + 1,
    person,
    score: 0.62 - i * 0.04,
    calls: 300 - i * 50,
    correct: 186 - i * 40,
    accuracy: 0.62 - i * 0.04,
    tickets: 60 - i * 10,
    perfect: 3 - i,
    streak: 9 - i,
  })),
  next: null,
});

export const SANDBOX_COMMUNITIES: z.infer<typeof zCommunityDetail>[] = [
  {
    id: "sandbox-sol-callers",
    slug: "sandbox-sol-callers",
    name: "Sandbox SOL callers",
    description: "A sample community for sandbox keys.",
    image: null,
    joinMode: "open",
    tags: ["solana"],
    kind: "player",
    verifiedCreator: false,
    memberCount: 128,
    rules: ["Be kind.", "No financial advice."],
    createdAt: T - 86_400 * 20,
    lastActiveAt: T - 600,
    owner: SANDBOX_PEOPLE[0] as PublicPerson,
  },
  {
    id: "sandbox-starter",
    slug: "sandbox-starter",
    name: "Sandbox starter room",
    description: "A sample starter community run by the team.",
    image: null,
    joinMode: "open",
    tags: ["newcomers"],
    kind: "starter",
    verifiedCreator: false,
    memberCount: 512,
    rules: ["Ask anything."],
    createdAt: T - 86_400 * 60,
    lastActiveAt: T - 60,
    owner: null,
  },
];

export const SANDBOX_TOURNAMENTS: z.infer<typeof zTournamentDetail>[] = [
  {
    id: "sandbox-cup-2",
    name: "Sandbox Cup 2",
    status: "upcoming",
    startsAt: T + 86_400,
    endsAt: T + 86_400 * 8,
    entrants: 0,
    description: "A sample tournament that has not started.",
    board: "tournament:sandbox-cup-2",
  },
  {
    id: "sandbox-cup-1",
    name: "Sandbox Cup 1",
    status: "finished",
    startsAt: T - 86_400 * 14,
    endsAt: T - 86_400 * 7,
    entrants: 64,
    description: "A sample tournament that has finished.",
    board: "tournament:sandbox-cup-1",
  },
];
