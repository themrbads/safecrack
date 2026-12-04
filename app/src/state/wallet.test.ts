// A connected wallet follows the player switching account, or disconnecting, inside the wallet.
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { describe, expect, it } from "vitest";
import { useWalletStore } from "./wallet";

const account = (address: string): WalletAccount => ({ address, publicKey: new Uint8Array(32), chains: ["solana:devnet"], features: [] });

function fakeWallet() {
  let listener: ((p: { accounts?: readonly WalletAccount[] }) => void) | null = null;
  const wallet = {
    version: "1.0.0",
    name: "Fake",
    icon: "data:image/svg+xml,<svg/>",
    chains: ["solana:devnet"],
    accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account("Acc1")] }) },
      "standard:events": {
        version: "1.0.0",
        on: (_: "change", fn: typeof listener) => {
          listener = fn;
          return () => {
            listener = null;
          };
        },
      },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy"], signTransaction: async () => [] },
    },
  } as unknown as Wallet;
  return { wallet, emit: (accounts: WalletAccount[]) => listener?.({ accounts }) };
}

describe("wallet store", () => {
  it("follows an account switch and falls back to the burner on disconnect", async () => {
    const { wallet, emit } = fakeWallet();
    await useWalletStore.getState().connectWallet(wallet);
    expect(useWalletStore.getState().connected?.signer.address).toBe("Acc1");
    emit([account("Acc2")]);
    expect(useWalletStore.getState().connected?.signer.address).toBe("Acc2");
    emit([]);
    expect(useWalletStore.getState().connected).toBeNull();
  });

  it("ignores changes from a wallet it switched away from", async () => {
    const { wallet, emit } = fakeWallet();
    await useWalletStore.getState().connectWallet(wallet);
    await useWalletStore.getState().switchToBurner();
    emit([account("Acc3")]);
    expect(useWalletStore.getState().connected).toBeNull();
  });
});
