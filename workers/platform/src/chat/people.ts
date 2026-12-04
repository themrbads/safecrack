// Owned by workstream: chat. How chat shows a person: profiles-stats' cards (contract 6), cut down
// to what a chat response may carry. A hidden wallet (wallet_visibility "hidden") is never in a
// response, a private profile has no link, and nothing returned here is keyed by wallet.
import { type ChatPerson, isWallet } from "@safecrack/shared/chat";
import type { ProfileCard } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { getProfileCards } from "../profiles/cards";
import { canView, targetByHandle } from "../profiles/store";

export const shortWallet = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

export const personOf = (c: ProfileCard): ChatPerson => ({
  wallet: c.wallet,
  handle: c.handle,
  name: c.displayName,
  avatar: c.avatar,
  href: c.href,
});

/**
 * People for these wallets as `viewer` may see them, in the same order (an array, not a Map, so
 * no wallet can end up next to a hidden person's handle in a response).
 */
export async function peopleFor(
  env: Pick<Env, "DB">,
  wallets: readonly string[],
  viewer?: string,
): Promise<ChatPerson[]> {
  const cards = await getProfileCards(env, wallets, viewer);
  return wallets.map((w) => personOf(cards.get(w) as ProfileCard));
}

/** "@handle", else the display name, else a short wallet when shown, else "A player". */
export function labelOf(p: ChatPerson): string {
  if (p.handle) return `@${p.handle}`;
  if (p.name) return p.name;
  return p.wallet ? shortWallet(p.wallet) : "A player";
}

export async function labelFor(env: Pick<Env, "DB">, wallet: string): Promise<string> {
  const [p] = await peopleFor(env, [wallet]);
  return labelOf(p as ChatPerson);
}

/**
 * The wallet a "who" names: a wallet as given, or a handle (not a private profile's: its owner
 * chose not to be found). Never says which of "no such handle" and "private" it was.
 */
export async function walletForWho(
  env: Pick<Env, "DB">,
  who: string,
  viewer: string,
): Promise<string | null> {
  if (isWallet(who)) return who;
  const t = await targetByHandle(env.DB, who);
  return t && canView(t, viewer) ? t.wallet : null;
}
