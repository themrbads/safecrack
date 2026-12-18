// What the player can do: buy (with the undo window), claim play-USDC, share, answer the
// feedback question. Plain functions over the stores, so any screen can call them.

import { buyTicket, faucet, sendFeedback as postFeedback } from "../lib/chain";
import { UNDO_SECS, expectAfterBuy } from "../lib/game";
import { readDevice } from "../lib/device";
import * as feel from "../lib/feel";
import { track } from "../lib/analytics";
import { reportError } from "../lib/errors";
import { PROGRAM_ID } from "../lib/program";
import { getHumanToken, humanCheckOn, needsFreshCheck } from "../lib/turnstile";
import type { BuyArgs, GameState } from "../lib/types";
import { useClock } from "./clock";
import { selectedPool } from "../features/modes/store";
import { currentState, refresh, useExpected } from "./game";
import { useHistory } from "./history";
import { useUi } from "./ui";
import { activeSigner } from "./wallet";

const later = (ms: number) => setTimeout(() => void refresh(), ms);

/** Why a buy failed, in the player's words. Nothing is taken when a buy fails. */
export function buyErrorText(message: string) {
  if (message.includes("RoundLocked"))
    return "That vault closed before your ticket arrived. No play-USDC was taken, and your calls are kept for the next one.";
  if (message.includes("only Safecrack instructions") || message.includes("Lighthouse"))
    return "Your wallet added its own checks to the ticket, and the server can't relay it yet. No play-USDC was taken. Try the burner wallet.";
  if (/reject|declin|cancel/i.test(message)) return "You cancelled in your wallet. No play-USDC was taken, and your calls are still set.";
  return `${message}. No play-USDC was taken, and your calls are still set.`;
}

const reason = (message: string) =>
  message.includes("RoundLocked")
    ? "round_locked"
    : /reject|declin|cancel/i.test(message)
      ? "wallet_rejected"
      : message.includes("changed")
        ? "wallet_changed_tx"
        : "error";

/** Why a ticket must not be sent now, or null. `forPool` is the vault the player was looking at
 *  when they pressed the button; `selected` is the vault this tab shows now (null: the main one).
 *  Only the main pool's state has no `assets` field (ADR 0012), so a main-pool tab holding a special
 *  vault's state is caught too. Round ids are per pool, so a mismatch would buy the wrong round. */
export function poolProblem(s: Pick<GameState, "pool" | "assets">, selected: string | null, forPool: string | null): string | null {
  if (forPool !== selected) return "You switched vaults, so the ticket was not sent";
  if (selected ? s.pool.address !== selected : s.assets !== undefined) return "This vault is still loading, so the ticket was not sent";
  return null;
}

export async function buy(args: BuyArgs, forPool: string | null = selectedPool()) {
  const s = currentState();
  const ui = useUi.getState();
  if (!s || ui.step) return;
  const signer = activeSigner();
  const props = { round: args.roundId, tail: !!args.poster, wallet: signer.kind };
  try {
    if (s.programId !== PROGRAM_ID) throw new Error("This server runs a different Safecrack program, so tickets can't be bought here");
    // A special vault: the state on screen must be that vault's, and the ticket goes to its pool.
    const pool = selectedPool();
    const problem = poolProblem(s, pool, forPool);
    if (problem) throw new Error(problem);
    const sig = await buyTicket(signer, pool ? { ...args, pool } : args, (step) => useUi.getState().set({ step }));
    const entry = { pool: s.pool.address, ...args, sig, at: Date.now() };
    useHistory.getState().add(entry);
    useExpected.getState().add(expectAfterBuy(s, signer.address, { sig, ...args }));
    useUi.getState().set({ lastBuy: { ...entry, status: "sent" } });
    track("ticket_submitted", props);
    if (args.poster) track("ticket_tailed", { round: args.roundId, wallet: signer.kind });
    feel.lockIn();
    later(1500);
    later(5000);
    return true;
  } catch (e) {
    const message = (e as Error).message ?? String(e);
    track("ticket_failed", { ...props, reason: reason(message) });
    if (reason(message) === "error") reportError(e, "buy");
    useUi.getState().say(buyErrorText(message), "bad");
    return false;
  } finally {
    useUi.getState().set({ step: null });
  }
}

/** Lock and Tail queue the ticket for a few seconds with Undo, then send it. The wait shrinks
 *  (or goes) when the vault is about to close, so Undo never costs anyone their ticket. */
export function queueBuy(args: BuyArgs, onSent?: () => void) {
  const ui = useUi.getState();
  const s = currentState();
  if (ui.queued || !s) return;
  const r = s.taking.find((x) => x.id === args.roundId);
  const wait = Math.min(UNDO_SECS, Math.floor((r?.lock ?? 0) - useClock.getState().now - 8));
  const forPool = selectedPool(); // the vault on screen now, even if the player leaves it during Undo
  const send = () => void buy(args, forPool).then((ok) => ok && onSent?.());
  if (wait < 1) return send();
  const id = setTimeout(() => {
    useUi.getState().set({ queued: null });
    send();
  }, wait * 1000);
  ui.set({ queued: { args, id, wait, until: Date.now() + wait * 1000 } });
}

export function undoBuy() {
  const { queued, set, say } = useUi.getState();
  if (!queued) return;
  clearTimeout(queued.id);
  set({ queued: null });
  say("Cancelled. Nothing was paid, and your calls are still set.");
}

/** The faucet, with a fresh human check first when this build asks for one. A token is single-use,
 *  so when the Worker still says it is missing or refused, one more check runs rather than a dead end. */
async function faucetWithCheck(owner: string) {
  if (!humanCheckOn()) return faucet(owner);
  try {
    return await faucet(owner, await getHumanToken());
  } catch (e) {
    if (!needsFreshCheck((e as Error).message)) throw e;
    return faucet(owner, await getHumanToken());
  }
}

export async function claimFaucet(auto = false) {
  const ui = useUi.getState();
  const owner = activeSigner().address;
  if (auto) ui.set({ funding: "working" });
  else ui.set({ busy: true });
  try {
    await faucetWithCheck(owner);
    useUi.getState().set({ funding: "done" });
    track("faucet_claimed", { auto });
    useUi.getState().say(auto ? "Your wallet is ready with 50.00 play-USDC." : "50.00 play-USDC on the way.");
    if (auto) void refresh();
    later(1500);
  } catch (e) {
    const message = (e as Error).message;
    if (auto) useUi.getState().set({ funding: `failed: ${message}` });
    else useUi.getState().say(message, "bad");
  } finally {
    useUi.getState().set({ busy: false });
  }
}

export async function share(t: { picks: number; roundId?: number }) {
  const owner = activeSigner().address;
  const url = `${location.origin}${import.meta.env.BASE_URL}play/tail?tail=${owner}-${t.picks}`;
  const mobile = readDevice().mobile && !!navigator.share;
  track("share_clicked", { method: mobile ? "sheet" : "copy", round: t.roundId ?? null });
  try {
    // Phones get the share sheet; on a computer a copied link is what people expect.
    if (mobile)
      await navigator.share({
        title: "Tail my Safecrack ticket",
        text: t.roundId
          ? `My five calls for Safecrack vault #${t.roundId}. Tail my ticket:`
          : "My five calls on Safecrack. Tail my ticket:",
        url,
      });
    else {
      await navigator.clipboard.writeText(url);
      useUi.getState().say("Link copied. Anyone who opens it can tail your ticket.");
    }
  } catch {
    /* share sheet dismissed */
  }
}

export async function sendFeedback(answer: string) {
  const ui = useUi.getState();
  ui.set({ busy: true });
  try {
    await postFeedback(activeSigner().address, useHistory.getState().history.length, answer);
    useHistory.getState().markAsked();
    useUi.getState().say("Thanks, that helps a lot.");
  } catch (e) {
    useUi.getState().say((e as Error).message, "bad");
  } finally {
    useUi.getState().set({ busy: false });
  }
}
