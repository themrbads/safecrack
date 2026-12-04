// Owned by workstream: vault-modes. On the classic Vault tab: which vault this is, and the way to
// the special vaults. Nothing while vault_modes is off.

import { Link } from "react-router";
import { CurrentModeBadge, useCurrentMode } from "./ModeBadge";

export function ModeBar() {
  const { on, pool } = useCurrentMode();
  if (!on || pool) return null;
  return (
    <div className="mode-bar">
      <CurrentModeBadge />
      <Link to="/modes">Special vaults</Link>
    </div>
  );
}
