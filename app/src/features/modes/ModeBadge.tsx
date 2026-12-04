// Owned by workstream: vault-modes. The small label that says which kind of vault this is.

import { MODE_INFO, type ModeId } from "@safecrack/shared";
import { useQuery } from "@tanstack/react-query";
import { useFlag } from "../../lib/flags";
import { fetchMode } from "./api";
import { useVaultPool } from "./store";
import "./modes.css";

export function ModeBadge({ mode, accent = "brass" }: { mode: ModeId; accent?: string }) {
  return <span className={`mode-badge accent-${accent}`}>{MODE_INFO[mode].title}</span>;
}

/** The mode this tab is playing: classic, or the special vault opened at /modes/:pool. */
export function useCurrentMode() {
  const on = useFlag("vault_modes");
  const pool = useVaultPool((v) => v.pool);
  const q = useQuery({ queryKey: ["modes", pool], queryFn: () => fetchMode(pool ?? ""), enabled: on && !!pool, staleTime: 30_000 });
  return { on, pool, view: pool ? (q.data ?? null) : null, error: q.error };
}

/** Badge for the vault in play; nothing while vault_modes is off. */
export function CurrentModeBadge() {
  const { on, view } = useCurrentMode();
  if (!on) return null;
  return view ? <ModeBadge mode={view.mode} accent={view.theme.accent} /> : <ModeBadge mode="classic" />;
}
