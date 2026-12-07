// Sign a short text with the wallet in use (the burner, or a connected wallet), as base64.
// Same two paths as progression/signin.ts, but for any message, not only the sign-in text.
import { burnerSignMessage } from "../../lib/wallets/burner";
import { signMessage } from "../../lib/wallets/standard";
import { useWalletStore } from "../../state/wallet";

export async function signText(text: string): Promise<string> {
  const { connected, burner } = useWalletStore.getState();
  const bytes = new TextEncoder().encode(text);
  let sig: Uint8Array;
  if (!connected) {
    sig = burnerSignMessage(burner, bytes);
  } else {
    const owner = connected.signer.address;
    const account = connected.wallet.accounts.find((a) => a.address === owner);
    if (!account) throw new Error(`${connected.wallet.name} isn't connected`);
    sig = await signMessage(connected.wallet, account, bytes);
  }
  return Buffer.from(sig).toString("base64");
}
