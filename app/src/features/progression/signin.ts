// Claiming XP needs the session cookie. The burner signs in silently; a connected wallet is
// asked to sign once (the same Sign In With Solana as You → Wallet).

import { signInWithServer } from "../../lib/auth";
import { burnerSignMessage } from "../../lib/wallets/burner";
import { signIn, signMessage } from "../../lib/wallets/standard";
import { useWalletStore } from "../../state/wallet";

export async function signInAsPlayer(): Promise<string> {
  const { connected, burner } = useWalletStore.getState();
  if (!connected) {
    return signInWithServer({ address: burner.publicKey.toBase58(), sign: (m) => burnerSignMessage(burner, m) });
  }
  const owner = connected.signer.address;
  const account = connected.wallet.accounts.find((a) => a.address === owner);
  return signInWithServer({
    address: owner,
    sign: (m) => {
      if (!account) throw new Error(`${connected.wallet.name} isn't connected`);
      return signMessage(connected.wallet, account, m);
    },
    siws: (input) => signIn(connected.wallet, input),
  });
}
