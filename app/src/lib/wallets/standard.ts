// Wallet Standard: wallets (Phantom, Solflare, Backpack, ...) announce themselves to the page,
// and we talk to every one through the same features. No per-wallet adapter code.
// https://github.com/wallet-standard/wallet-standard

import { Buffer } from "buffer";
import { Transaction } from "@solana/web3.js";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import {
  SolanaSignIn,
  SolanaSignMessage,
  SolanaSignTransaction,
  type SolanaSignInFeature,
  type SolanaSignInInput,
  type SolanaSignMessageFeature,
  type SolanaSignTransactionFeature,
} from "@solana/wallet-standard-features";
import type { TicketSigner } from "../chain";

export const CHAIN = "solana:devnet";
const CONNECT = "standard:connect";
const DISCONNECT = "standard:disconnect";

type ConnectFeature = {
  [CONNECT]: { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }> };
};
type DisconnectFeature = { [DISCONNECT]?: { disconnect(): Promise<void> } };
const EVENTS = "standard:events";
type EventsFeature = {
  [EVENTS]?: { on(event: "change", listener: (props: { accounts?: readonly WalletAccount[] }) => void): () => void };
};

/** A wallet we can buy tickets with: it connects and signs Solana transactions. */
export const usable = (w: Wallet) =>
  CONNECT in w.features && SolanaSignTransaction in w.features && w.chains.some((c) => c.startsWith("solana:"));

let registry: ReturnType<typeof getWallets> | null = null;
const reg = () => (registry ??= getWallets());

let snapshot: readonly Wallet[] = [];
function refreshSnapshot() {
  snapshot = reg().get().filter(usable);
}

/** Subscribe to wallets appearing or going away (for useSyncExternalStore). */
export function subscribeWallets(fn: () => void) {
  refreshSnapshot();
  const offs = [reg().on("register", () => (refreshSnapshot(), fn())), reg().on("unregister", () => (refreshSnapshot(), fn()))];
  return () => offs.forEach((off) => off());
}
export const listWallets = () => snapshot;
export const findWallet = (name: string) =>
  reg()
    .get()
    .filter(usable)
    .find((w) => w.name === name) ?? null;

export async function connect(wallet: Wallet, silent = false): Promise<WalletAccount | null> {
  const { accounts } = await (wallet.features as ConnectFeature)[CONNECT].connect(silent ? { silent: true } : undefined);
  return solanaAccount(accounts) ?? accounts[0] ?? null;
}

const solanaAccount = (accounts: readonly WalletAccount[]) => accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? null;

/** Hear the player switch account or disconnect inside the wallet. `onChange` gets the new
 *  account, or null when the wallet no longer shares one. Returns an unsubscribe function. */
export function watchAccount(wallet: Wallet, onChange: (account: WalletAccount | null) => void): () => void {
  const events = (wallet.features as EventsFeature)[EVENTS];
  if (!events) return () => {};
  return events.on("change", ({ accounts }) => {
    if (accounts) onChange(solanaAccount(accounts));
  });
}

export async function disconnect(wallet: Wallet) {
  await (wallet.features as DisconnectFeature)[DISCONNECT]?.disconnect().catch(() => {});
}

export function standardSigner(wallet: Wallet, account: WalletAccount): TicketSigner {
  return {
    address: account.address,
    kind: "standard",
    name: wallet.name,
    async signTransaction(tx) {
      const feature = (wallet.features as SolanaSignTransactionFeature)[SolanaSignTransaction];
      // The relayer signs after the wallet, so the wallet sees an unsigned fee payer slot.
      const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
      const [out] = await feature.signTransaction({ account, transaction: new Uint8Array(bytes), chain: CHAIN });
      if (!out) throw new Error("Your wallet didn't sign the ticket");
      return Transaction.from(Buffer.from(out.signedTransaction));
    },
  };
}

export async function signMessage(wallet: Wallet, account: WalletAccount, message: Uint8Array): Promise<Uint8Array> {
  const feature = (wallet.features as Partial<SolanaSignMessageFeature>)[SolanaSignMessage];
  if (!feature) throw new Error(`${wallet.name} can't sign messages`);
  const [out] = await feature.signMessage({ account, message });
  if (!out) throw new Error("No signature came back");
  return out.signature;
}

/** Sign In With Solana when the wallet supports it: returns the text it signed and the signature. */
export async function signIn(wallet: Wallet, input: SolanaSignInInput) {
  const feature = (wallet.features as Partial<SolanaSignInFeature>)[SolanaSignIn];
  if (!feature) return null;
  const [out] = await feature.signIn(input);
  return out ? { address: out.account.address, message: out.signedMessage, signature: out.signature } : null;
}
