// Local UI state that more than one screen needs: the calls being set, the ticket waiting
// out its undo window, the buy in progress, the last receipt, toasts and the faucet.
// Server data lives in TanStack Query (state/game.ts), not here.

import { create } from "zustand";
import type { BuyStep } from "../lib/chain";
import { EMPTY } from "../lib/game";
import { readJson, writeJson } from "../lib/storage";
import type { BuyArgs, Draft, HistoryEntry } from "../lib/types";

const DRAFT_KEY = "safecrack.draft.v1";

export interface Queued {
  args: BuyArgs;
  id: ReturnType<typeof setTimeout>;
  /** Seconds the undo window lasts. */
  wait: number;
  /** When it sends, in ms. */
  until: number;
}

export type ReceiptStatus = "sent" | "landed" | "unknown";
export type LastBuy = HistoryEntry & { status: ReceiptStatus };
export interface Toast {
  text: string;
  kind: "ok" | "bad";
  id: number;
}
/** null, "working" (first-visit top-up), "done" (sent, balance not seen yet) or "failed: why". */
export type Funding = null | "working" | "done" | `failed: ${string}`;

interface Ui {
  draft: Draft;
  queued: Queued | null;
  step: BuyStep | null;
  lastBuy: LastBuy | null;
  toast: Toast | null;
  funding: Funding;
  busy: boolean;
  setDraft(picks: Draft): void;
  say(text: string, kind?: Toast["kind"]): void;
  set(patch: Partial<Omit<Ui, "setDraft" | "say" | "set">>): void;
}

export const useUi = create<Ui>((set) => ({
  draft: readJson<{ picks: Draft }>(DRAFT_KEY, { picks: EMPTY }).picks,
  queued: null,
  step: null,
  lastBuy: null,
  toast: null,
  funding: null,
  busy: false,
  setDraft(picks) {
    set({ draft: picks });
    writeJson(DRAFT_KEY, { picks });
  },
  say: (text, kind = "ok") => set({ toast: { text, kind, id: Date.now() } }),
  set: (patch) => set(patch),
}));
