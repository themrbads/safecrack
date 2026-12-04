// Sound and vibration switches, kept in step with lib/feel (which saves them).

import { create } from "zustand";
import * as feel from "../lib/feel";

interface Settings {
  sound: boolean;
  vibration: boolean;
  toggleSound(): void;
  toggleVibration(): void;
}

export const useSettings = create<Settings>((set, get) => ({
  sound: feel.soundOn(),
  vibration: feel.vibrationOn(),
  toggleSound() {
    const next = !get().sound;
    feel.setSound(next);
    set({ sound: next });
  },
  toggleVibration() {
    const next = !get().vibration;
    feel.setVibration(next);
    set({ vibration: next });
  },
}));
