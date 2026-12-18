import { tailParam } from "@safecrack/shared/share";
import { useDevice } from "../../lib/device";
import { track } from "../../lib/analytics";
import { claimFaucet, queueBuy, share, undoBuy } from "../../state/actions";
import { useGame } from "../../state/game";
import { useHistory } from "../../state/history";
import { useUi } from "../../state/ui";
import { activeSigner, useWalletStore } from "../../state/wallet";
import { CallPrices } from "../call-markets/CallPrices";
import { VaultChatDock } from "../chat/VaultChatDock";
import { ModeBar } from "../modes/ModeBar";
import { useProfile } from "../profiles/api";
import { ticketAddress } from "../share/ticketAddress";
import { useShare } from "../share/useShare";
import { walletPublic } from "../share/walletPublic";
import { Builder } from "../ticket-builder/Builder";
import { Rail } from "./Rail";
import { Strip } from "./Strip";

/** The Vault tab: the ticket builder, with the door, pot and vaults beside it. */
export function VaultPage() {
  const { s, me, now, target } = useGame();
  const ui = useUi();
  const firstVisit = useHistory((h) => h.history.length === 0);
  const wallet = useWalletStore((w) => w.connected?.wallet.name);
  const dev = useDevice();
  const sharing = useShare();
  const mine = useProfile("me", sharing.enabled);
  // With the sharing flag, the receipt's share opens the sheet with the ticket's own page.
  const shareTicket = (t: { pool: string; roundId: number; picks: number }) => {
    const owner = activeSigner().address;
    const ticket = ticketAddress(s.programId, t.pool, t.roundId, owner, t.picks);
    // The tail value carries the wallet, so a hidden (or unchecked) wallet shares without it.
    const showWallet = walletPublic({ profile: mine.data?.profile, error: mine.error });
    sharing.open({ kind: "ticket", roundId: t.roundId, ticket, tail: tailParam(owner, t.picks, showWallet) });
  };
  return (
    <>
      <div className="play">
        <ModeBar />
        <Strip s={s} now={now} />
        <Builder
          s={s}
          me={me}
          now={now}
          target={target}
          onBuy={(args) => queueBuy(args)}
          queued={ui.queued}
          onUndo={undoBuy}
          step={ui.step}
          lastBuy={ui.lastBuy}
          onShare={sharing.enabled ? shareTicket : share}
          onAnother={() => ui.set({ lastBuy: null })}
          funding={ui.funding}
          onFaucet={() => void claimFaucet()}
          busy={ui.busy}
          firstVisit={firstVisit}
          draft={ui.draft}
          setDraft={ui.setDraft}
          input={dev.input}
          wallet={wallet}
          onBuilt={(picks) => track("ticket_built", { picks, round: target.round?.id ?? null })}
        />
        <Rail s={s} now={now} draft={ui.draft} />
      </div>
      <CallPrices s={s} now={now} />
      <VaultChatDock />
    </>
  );
}
