// Duel calls to the Worker (/api/v1/challenges, workstream: head-to-head). The Worker decides
// what each person may do (`you`); the app only shows the buttons it is told about.
import type { BoardRow, ChallengeView, RecordView, VersusView } from "@safecrack/shared/challenges";
import { Buffer } from "buffer";
import { Transaction } from "@solana/web3.js";
import { useQuery } from "@tanstack/react-query";
import { API, errorText } from "../../lib/api";
import { accountBase, currentAccount } from "../../lib/auth";
import { signedProblem, type TicketSigner } from "../../lib/chain";
import { PROGRAM_ID } from "../../lib/program";

export type { BoardRow, ChallengeView, RecordView, VersusView };

/** ".../api/v1/challenges" when the app talks to the Worker; null for the old round server. */
export const challengesBase = (): string | null => {
  const b = accountBase(API);
  return b ? `${b}/challenges` : null;
};

export async function req<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const base = challengesBase();
  if (!base) throw new Error("Duels need the Safecrack server");
  const r = await fetch(base + path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    credentials: "include",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(errorText(j, r.status), r.status);
  return j as T;
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface RoundOption {
  roundId: number;
  lockTs: number;
}
export interface PoolOption {
  pool: string;
  main: boolean;
  rounds: RoundOption[];
}
export interface Options {
  presets: number[];
  cap: number;
  pools: PoolOption[];
  /** Present when signed in. */
  walletHidden?: boolean;
}

export interface Suggestion {
  handle: string | null;
  displayName: string | null;
  avatar: string;
}

export const useOptions = () => useQuery({ queryKey: ["duels", "options"], queryFn: () => req<Options>("/options"), staleTime: 15_000 });
export const useSuggestions = (on: boolean) =>
  useQuery({
    queryKey: ["duels", "suggestions"],
    queryFn: () => req<{ items: Suggestion[] }>("/suggestions"),
    enabled: on,
    staleTime: 60_000,
  });
export const useMine = (on: boolean) =>
  useQuery({
    queryKey: ["duels", "mine"],
    queryFn: () => req<{ items: ChallengeView[] }>("/?mine=1"),
    enabled: on,
    refetchInterval: 20_000,
  });
export const useBoard = () => useQuery({ queryKey: ["duels", "board"], queryFn: () => req<BoardRow[]>("/leaderboard"), staleTime: 60_000 });
export const useChallenge = (id: string) =>
  useQuery({
    queryKey: ["duels", "one", id],
    queryFn: () => req<{ challenge: ChallengeView }>(`/${encodeURIComponent(id)}`).then((r) => r.challenge),
    refetchInterval: (q) =>
      q.state.data && ["settled", "cancelled", "declined", "expired", "blocked"].includes(q.state.data.status) ? false : 8_000,
    retry: (n, e) => !(e instanceof HttpError && e.status === 404) && n < 2,
  });
export const useVersus = (a: string, b: string) =>
  useQuery({
    queryKey: ["duels", "vs", a, b],
    queryFn: () => req<VersusView>(`/vs/${encodeURIComponent(a)}/${encodeURIComponent(b)}`),
    retry: false,
  });
export const useRecord = (handle: string) =>
  useQuery({
    queryKey: ["duels", "record", handle],
    queryFn: () => req<RecordView>(`/record/${encodeURIComponent(handle)}`),
    retry: false,
  });
export const useAccount = () => useQuery({ queryKey: ["account"], queryFn: () => currentAccount(), staleTime: 60_000 });

// ---------- signing ----------

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

/** Why a transaction the Worker prepared must not be signed, or null: exactly one instruction of
 *  the Safecrack program (plus fee and Lighthouse checks) that this wallet signs. */
export function duelPreparedProblem(tx: Transaction, owner: string): string | null {
  const own = tx.instructions.filter((ix) => ix.programId.toBase58() !== COMPUTE_BUDGET && ix.programId.toBase58() !== LIGHTHOUSE);
  const [only] = own;
  if (own.length !== 1 || !only || only.programId.toBase58() !== PROGRAM_ID)
    return "The server sent a transaction that isn't a duel step, so it was not signed";
  if (!only.keys.some((k) => k.isSigner && k.pubkey.toBase58() === owner))
    return "That transaction is for another wallet, so it was not signed";
  return null;
}

export type StepName = "preparing" | "signing" | "sending";

/** Prepare a duel step on the Worker, check it, sign it with the player's wallet, and relay it. */
export async function runStep<T extends { step: string }>(
  signer: TicketSigner,
  body: T,
  onStep: (s: StepName) => void = () => {},
): Promise<{ signature: string; prepared: { duel?: string; duelId?: string; lockTs?: number } }> {
  onStep("preparing");
  const prepared = await req<{ tx: string; duel?: string; duelId?: string; lockTs?: number }>("/tx/prepare", { body });
  const tx = Transaction.from(Buffer.from(prepared.tx, "base64"));
  const bad = duelPreparedProblem(tx, signer.address);
  if (bad) throw new Error(bad);
  onStep("signing");
  const signed = await signer.signTransaction(tx);
  const problem = signedProblem(tx, signed, signer.address);
  if (problem) throw new Error(problem.replace("ticket", "step"));
  onStep("sending");
  const { signature } = await req<{ signature: string }>("/tx/relay", {
    body: { tx: signed.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") },
  });
  return { signature, prepared };
}

/** Retry `fn` while the chain read model is still catching up (the Worker answers 409 then). */
export async function untilVisible<T>(
  fn: () => Promise<T>,
  { tries = 10, waitMs = 2_500, retryOn = [409] }: { tries?: number; waitMs?: number; retryOn?: number[] } = {},
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof HttpError && retryOn.includes(e.status)) || i + 1 >= tries) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
