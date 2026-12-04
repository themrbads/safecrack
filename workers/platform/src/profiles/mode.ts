// Owned by workstream: profiles-stats. The one place stats ask "which game mode is this pool?".
// vault-modes (Wave 2) adds the real pool -> mode mapping; until it merges every pool is classic.

export const DEFAULT_MODE = "classic";

export function modeForPool(_pool: string): string {
  return DEFAULT_MODE;
}
