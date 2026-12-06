// The chat dock under the vault page: this round's vault room, and the global room beside it.
// Closed by default, so no socket opens until the player asks for it. Needs the `chat` flag.
import { useState } from "react";
import { Link } from "react-router";
import { useFlag } from "../../lib/flags";
import { useGame } from "../../state/game";
import { chatOrigin, useRoomList, useSession } from "./api";
import { RoomView } from "./RoomView";

export function VaultChatDock() {
  const on = useFlag("chat");
  if (!on || chatOrigin === null) return null;
  return <Dock />;
}

function Dock() {
  const { target } = useGame();
  const session = useSession();
  const rooms = useRoomList(session.data);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"vault" | "global">("vault");
  const vaults = (rooms.data?.rooms ?? []).filter((r) => r.kind === "vault" && r.status !== "closed");
  const roundId = target.round?.id;
  const vault = vaults.find((r) => r.title === `Vault #${roundId}`) ?? vaults[0];
  // No vault room yet (the server opens one once the round is indexed): Everyone is the fallback.
  const active = tab === "vault" && vault ? vault.id : "global";
  return (
    <section className="chat-dock" aria-label="Vault chat">
      <div className="chat-dock-bar">
        <button type="button" className="btn btn-ghost btn-small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide chat" : "Chat"}
        </button>
        {open && (
          <div className="chat-tabs" role="tablist" aria-label="Room">
            {(["vault", "global"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={`chat-tab${tab === t ? " on" : ""}`}
                onClick={() => setTab(t)}
              >
                {t === "vault" ? (vault?.title ?? "This vault") : "Everyone"}
              </button>
            ))}
          </div>
        )}
        <Link className="btn-link fine" to="/chat">
          All rooms
        </Link>
      </div>
      {open && <RoomView key={active} roomId={active} compact />}
    </section>
  );
}
