// One clock for the whole app, in the server's time: the round server's `now` sets the
// offset, and a single one-second tick drives every countdown.

import { create } from "zustand";

interface Clock {
  offset: number;
  now: number;
  setOffset(offset: number): void;
  tick(): void;
}

export const useClock = create<Clock>((set, get) => ({
  offset: 0,
  now: Date.now() / 1000,
  setOffset: (offset) => set({ offset, now: Date.now() / 1000 + offset }),
  tick: () => set({ now: Date.now() / 1000 + get().offset }),
}));

export const useNow = () => useClock((c) => c.now);

/** Start the tick; returns a stop function. */
export function startClock() {
  const id = setInterval(() => useClock.getState().tick(), 1000);
  return () => clearInterval(id);
}
