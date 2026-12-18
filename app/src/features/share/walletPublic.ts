// Whether the signed-in player's wallet may appear in a link they share. A link that carries the
// address undoes a hidden wallet, so only a profile that says "public" (or no profile at all)
// passes; a failed or pending check keeps the address out.
import { ApiError, type Profile } from "../profiles/api";

export function walletPublic(state: { profile?: Profile; error?: unknown }): boolean {
  if (state.profile) return !state.profile.walletHidden;
  // No server in this build, signed out, or no profile yet: there is no setting to honour.
  const e = state.error;
  return e instanceof ApiError && (e.status === 0 || e.status === 401 || e.status === 404);
}
