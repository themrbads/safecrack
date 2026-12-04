// Owned by workstream: vault-modes. Which vault this tab plays: the main pool (null) or the pool
// of a special vault opened at /modes/:pool. The state query, /prepare and the buy guard read it.

import { create } from "zustand";

export const useVaultPool = create<{ pool: string | null; set: (pool: string | null) => void }>((set) => ({
  pool: null,
  set: (pool) => set({ pool }),
}));

export const selectedPool = () => useVaultPool.getState().pool;
