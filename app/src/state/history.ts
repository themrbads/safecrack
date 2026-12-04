// What this browser remembers per wallet: tickets bought, reveals already watched, and
// whether the feedback question was answered. Kept in localStorage under the owner's address.

import { create } from "zustand";
import { readJson, writeJson } from "../lib/storage";
import type { HistoryEntry } from "../lib/types";

interface History {
  owner: string;
  history: HistoryEntry[];
  seen: string[];
  asked: boolean;
  load(owner: string): void;
  add(entry: HistoryEntry): void;
  markSeen(key: string): void;
  markAsked(): void;
}

const read = (owner: string) => ({
  owner,
  history: readJson<HistoryEntry[]>(`safecrack.history.${owner}`, []),
  seen: readJson<string[]>(`safecrack.seen.${owner}`, []),
  asked: readJson(`safecrack.asked.${owner}`, false),
});

export const useHistory = create<History>((set, get) => ({
  owner: "",
  history: [],
  seen: [],
  asked: false,
  load(owner) {
    if (get().owner !== owner) set(read(owner));
  },
  add(entry) {
    const { owner, history } = get();
    const next = [...history, entry];
    set({ history: next });
    writeJson(`safecrack.history.${owner}`, next);
  },
  markSeen(key) {
    const { owner, seen } = get();
    const next = [...seen, key].slice(-50);
    set({ seen: next });
    writeJson(`safecrack.seen.${owner}`, next);
  },
  markAsked() {
    set({ asked: true });
    writeJson(`safecrack.asked.${get().owner}`, true);
  },
}));
