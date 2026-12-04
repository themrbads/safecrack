// Which wallet the player is using: the burner (default) or a connected Wallet Standard wallet.
// The last connected wallet's name is remembered so a reload reconnects it quietly.

import { create } from "zustand";
import type { Keypair } from "@solana/web3.js";
import type { Wallet } from "@wallet-standard/base";
import type { TicketSigner } from "../lib/chain";
import { burnerSigner, loadBurner, resetBurner } from "../lib/wallets/burner";
import { connect, disconnect, findWallet, standardSigner } from "../lib/wallets/standard";
import { readText, writeText } from "../lib/storage";
import { track } from "../lib/analytics";

const LAST = "safecrack.wallet.v1";

interface WalletState {
  burner: Keypair;
  /** The burner was made on this visit (a brand-new player). */
  burnerNew: boolean;
  /** A connected wallet, or null when the burner is in use. */
  connected: { wallet: Wallet; signer: TicketSigner } | null;
  connecting: string | null;
  error: string | null;
  connectWallet(wallet: Wallet): Promise<void>;
  reconnect(): Promise<void>;
  switchToBurner(): Promise<void>;
  resetBurner(): void;
}

const first = loadBurner();

export const useWalletStore = create<WalletState>((set, get) => ({
  burner: first.keypair,
  burnerNew: first.created,
  connected: null,
  connecting: null,
  error: null,

  async connectWallet(wallet) {
    set({ connecting: wallet.name, error: null });
    try {
      const account = await connect(wallet);
      if (!account) throw new Error(`${wallet.name} has no Solana account`);
      writeText(LAST, wallet.name);
      set({ connected: { wallet, signer: standardSigner(wallet, account) }, connecting: null });
      track("wallet_connected", { kind: "standard", wallet: wallet.name });
    } catch (e) {
      set({ connecting: null, error: (e as Error).message || `${wallet.name} didn't connect` });
    }
  },

  /** On load: reconnect the last wallet without a prompt, if it allows that. */
  async reconnect() {
    const name = readText(LAST);
    const wallet = name ? findWallet(name) : null;
    if (!wallet || get().connected) return;
    try {
      const account = await connect(wallet, true);
      if (account) set({ connected: { wallet, signer: standardSigner(wallet, account) } });
    } catch {
      /* the wallet wants a prompt: stay on the burner until the player connects */
    }
  },

  async switchToBurner() {
    const c = get().connected;
    writeText(LAST, null);
    set({ connected: null });
    if (c) await disconnect(c.wallet);
  },

  resetBurner() {
    const next = resetBurner();
    set({ burner: next.keypair, burnerNew: true });
  },
}));

/** The signer tickets are bought with right now. */
export function activeSigner(s: Pick<WalletState, "connected" | "burner"> = useWalletStore.getState()): TicketSigner {
  return s.connected?.signer ?? burnerSigner(s.burner);
}

export const useOwner = () => useWalletStore((s) => s.connected?.signer.address ?? s.burner.publicKey.toBase58());
export const useWalletKind = () => useWalletStore((s) => (s.connected ? s.connected.wallet.name : "Burner"));

