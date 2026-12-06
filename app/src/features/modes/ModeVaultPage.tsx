// Owned by workstream: vault-modes. /modes/:pool: a special vault. Points the game state, /prepare
// and the buy guard at that pool while open, under a header in the vault's own accent.

import { useEffect } from "react";
import { Link, Navigate, useParams } from "react-router";
import { EMPTY } from "../../lib/game";
import { useFlag } from "../../lib/flags";
import { useGameState } from "../../state/game";
import { useUi } from "../../state/ui";
import { VaultPage } from "../vault/VaultPage";
import { useCurrentMode, ModeBadge } from "./ModeBadge";
import { useVaultPool } from "./store";
import "./modes.css";

/** Calls and receipts belong to one vault: start clean when entering or leaving one. */
const clean = () => {
  const ui = useUi.getState();
  ui.setDraft(EMPTY);
  ui.set({ lastBuy: null });
};

export function ModeVaultPage() {
  const { pool = "" } = useParams();
  const on = useFlag("vault_modes");
  const set = useVaultPool((v) => v.set);
  useEffect(() => {
    if (!on) return;
    set(pool);
    clean();
    return () => {
      set(null);
      clean();
    };
  }, [on, pool, set]);
  const { view, error } = useCurrentMode();
  const { s, error: stateError } = useGameState();
  if (!on) return <Navigate to="/" replace />;
  if (error) {
    return (
      <section className="mode-header">
        <h1>This vault isn't open</h1>
        <p>
          It may have ended. <Link to="/modes">See the vaults that are open</Link>.
        </p>
      </section>
    );
  }
  const ready = s?.pool.address === pool;
  return (
    <>
      {view && (
        <header className={`mode-header accent-${view.theme.accent ?? "brass"}`}>
          <ModeBadge mode={view.mode} accent={view.theme.accent} />
          <h1>{view.title}</h1>
          <Link to="/modes">All vaults</Link>
          <p>{view.theme.tagline ?? view.blurb}</p>
        </header>
      )}
      {ready ? (
        <VaultPage />
      ) : stateError ? (
        <p className="note" role="alert">
          This vault isn't taking tickets right now. <Link to="/modes">See the other vaults</Link>.
        </p>
      ) : (
        <div className="skeleton" role="status" aria-label="Opening the vault">
          <div className="sk sk-wide" />
        </div>
      )}
    </>
  );
}
