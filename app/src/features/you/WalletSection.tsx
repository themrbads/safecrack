import { useEffect, useState, useSyncExternalStore } from "react";
import { currentAccount, signInWithServer, signOut } from "../../lib/auth";
import { explorer, short } from "../../lib/format";
import { useFlag } from "../../lib/flags";
import { burnerSignMessage } from "../../lib/wallets/burner";
import { loadLinks, makeLink, saveLink } from "../../lib/wallets/link";
import { listWallets, signIn, signMessage, subscribeWallets } from "../../lib/wallets/standard";
import { claimAfterSignIn } from "../share/referral";
import { useUi } from "../../state/ui";
import { refreshProfiles } from "../profiles/api";
import { useOwner, useWalletStore } from "../../state/wallet";
import { dropThisDevice } from "../notifications/usePush";

function Address({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  }
  return (
    <div className="addr">
      <span className="mono" data-addr>
        {address}
      </span>
      <button type="button" className="btn btn-ghost btn-small" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Phantom, Solflare and any other Wallet Standard wallet the browser has. */
function Wallets() {
  const wallets = useSyncExternalStore(subscribeWallets, listWallets);
  const { connected, connecting, error, connectWallet, switchToBurner } = useWalletStore();
  if (connected)
    return (
      <div className="row-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => void switchToBurner()}>
          Use the burner instead
        </button>
      </div>
    );
  return (
    <div className="wallets">
      {wallets.length === 0 ? (
        <p className="fine">No Solana wallet found in this browser. Phantom and Solflare show up here once installed.</p>
      ) : (
        <div className="row-actions">
          {wallets.map((w) => (
            <button
              key={w.name}
              type="button"
              className="btn btn-ghost btn-small wallet-btn"
              disabled={!!connecting}
              onClick={() => void connectWallet(w)}
            >
              {w.icon && <img src={w.icon} alt="" width="18" height="18" />}
              {connecting === w.name ? `Connecting ${w.name}…` : `Connect ${w.name}`}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Sign one statement with the burner and the connected wallet, so they count as one player. */
function LinkBurner() {
  const { burner, connected } = useWalletStore();
  const say = useUi((u) => u.say);
  const burnerAddr = burner.publicKey.toBase58();
  const [linked, setLinked] = useState(() => loadLinks().some((l) => l.burner === burnerAddr && l.wallet === connected?.signer.address));
  const [working, setWorking] = useState(false);
  if (!connected) return null;
  const { wallet, signer } = connected;
  async function link() {
    setWorking(true);
    try {
      const account = wallet.accounts.find((a) => a.address === signer.address);
      if (!account) throw new Error(`${wallet.name} isn't connected`);
      const l = await makeLink(
        burnerAddr,
        signer.address,
        (m) => burnerSignMessage(burner, m),
        (m) => signMessage(wallet, account, m),
      );
      saveLink(l);
      setLinked(true);
      say("Your burner is linked to this wallet.");
    } catch (e) {
      say((e as Error).message, "bad");
    } finally {
      setWorking(false);
    }
  }
  return linked ? (
    <p className="fine">Your burner is linked to this wallet in this browser.</p>
  ) : (
    <button type="button" className="btn btn-ghost btn-small" disabled={working} onClick={() => void link()}>
      Link my burner to {wallet.name}
    </button>
  );
}

/** Sign In With Solana with the wallet in use, so the server knows this browser is that wallet. */
function SignIn() {
  const { burner, connected } = useWalletStore();
  const owner = useOwner();
  const say = useUi((u) => u.say);
  const [account, setAccount] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let live = true;
    void currentAccount().then((a) => live && setAccount(a));
    return () => {
      live = false;
    };
  }, []);
  async function go() {
    setWorking(true);
    try {
      const account = connected?.wallet.accounts.find((a) => a.address === owner);
      const signer = connected
        ? {
            address: owner,
            sign: (m: Uint8Array) => {
              if (!account) throw new Error(`${connected.wallet.name} isn't connected`);
              return signMessage(connected.wallet, account, m);
            },
            siws: (input: Parameters<typeof signIn>[1]) => signIn(connected.wallet, input),
          }
        : { address: owner, sign: (m: Uint8Array) => burnerSignMessage(burner, m) };
      const wallet = await signInWithServer(signer);
      setAccount(wallet);
      void refreshProfiles();
      say("Signed in.");
      // Referrals: attribute this wallet to the invite it came from (first one wins, server decides).
      void claimAfterSignIn(wallet);
    } catch (e) {
      say((e as Error).message, "bad");
    } finally {
      setWorking(false);
    }
  }
  if (account === owner)
    return (
      <p className="fine">
        Signed in as{" "}
        <span className="mono" data-addr>
          {short(account)}
        </span>
        .{" "}
        <button
          type="button"
          className="btn-link"
          onClick={() =>
            void dropThisDevice()
              .then(() => signOut())
              .then(() => {
                setAccount(null);
                void refreshProfiles();
              })
          }
        >
          Sign out
        </button>
      </p>
    );
  return (
    <button type="button" className="btn btn-ghost btn-small" disabled={working} onClick={() => void go()}>
      Sign in with {connected ? connected.wallet.name : "this wallet"}
    </button>
  );
}

export function WalletSection() {
  const owner = useOwner();
  const { connected, resetBurner } = useWalletStore();
  const connectOn = useFlag("wallet-connect");
  const linkOn = useFlag("wallet-link");
  const signInOn = useFlag("sign-in");
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <h3 className="sub-head">Wallet</h3>
      <Address address={owner} />
      <p className="fine">
        {connected
          ? `Your ${connected.wallet.name} wallet on devnet. You approve each ticket in ${connected.wallet.name}, and Safecrack pays the network fees.`
          : "A throwaway devnet wallet kept in this browser. Play money only, and Safecrack pays the network fees. Clearing your browser data loses it."}{" "}
        <a href={explorer(owner)} data-addr-link>
          View on explorer
        </a>
      </p>
      {connectOn && <Wallets />}
      {connectOn && linkOn && <LinkBurner />}
      {signInOn && <SignIn />}
      {!connected &&
        (confirm ? (
          // biome-ignore lint/a11y/useSemanticElements: a labelled group of two buttons, not a form
          <div className="review" role="group" aria-label="Confirm new wallet">
            <p>Start over with a new wallet? This one and its tickets stay behind.</p>
            <div className="row-actions">
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => {
                  setConfirm(false);
                  resetBurner();
                }}
              >
                Yes, new wallet
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirm(false)}>
                Keep this one
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirm(true)}>
            New wallet
          </button>
        ))}
    </>
  );
}
