// Owned by workstream: public-api. Sample data for the sandbox: an sk_test_ key answers every
// public route from here, so a developer can build against realistic answers with no real data
// and no risk. Fixed values only: the same call always returns the same body. Nothing here is a
// real wallet, round or signature.
import type { PublicVault, PublicVaultDetail, z, zVaultCrowd, zVaultResult } from "./public-api";

const POOL = "SandboxPoo1111111111111111111111111111111111";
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
    address: "SandboxRound111111111111111111111111111111113",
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
    address: "SandboxRound111111111111111111111111111111112",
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
    address: "SandboxRound111111111111111111111111111111111",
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
