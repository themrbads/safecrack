// /chat: every public room plus your own (communities, tournaments, DMs, groups), with unread
// dots. /chat/:roomId: one room.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useFlag } from "../../lib/flags";
import { type ChatRoomSummary, chatCall, useRoomInfo, useRoomList, useUnread } from "./api";
import { ChatGate } from "./Gate";
import { CreateGroup } from "./Groups";
import { RoomView, personName } from "./RoomView";

export const roomPath = (r: Pick<ChatRoomSummary, "id" | "kind">) =>
  r.kind === "group" ? `/groups/${encodeURIComponent(r.id.slice("group:".length))}` : `/chat/${encodeURIComponent(r.id)}`;

export function roomTitle(r: ChatRoomSummary): string {
  if (r.kind === "dm") return r.peer ? personName(r.peer) : "Direct message";
  if (r.title) return r.title;
  if (r.kind === "global") return "Everyone";
  if (r.kind === "asset") return `${r.ref ?? ""} traders`;
  return r.kind[0]?.toUpperCase() + r.kind.slice(1);
}

function Row({ r, unread }: { r: ChatRoomSummary; unread: number }) {
  return (
    <li>
      <Link to={roomPath(r)} className="chat-row-link">
        <span className="chat-row-main">
          <span className="chat-row-title">{roomTitle(r)}</span>
          {r.pinned_text && <span className="fine chat-row-sub">📌 {r.pinned_text}</span>}
          {r.status === "locked" && <span className="fine chat-row-sub">Read-only until the vault settles</span>}
        </span>
        {unread > 0 && (
          <span className="chat-dot num" role="img" aria-label={`${unread} unread`}>
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </Link>
    </li>
  );
}

function Home({ me }: { me: string | null }) {
  const rooms = useRoomList(me);
  const unread = useUnread(me);
  const dms = useFlag("chat_dms");
  const groups = useFlag("chat_groups");
  const [making, setMaking] = useState(false);
  const counts = new Map((unread.data?.rooms ?? []).map((u) => [u.room, u.unread]));
  const mine = (rooms.data?.mine ?? []).filter((r) => r.kind !== "dm");
  const pending = unread.data?.requests ?? 0;
  return (
    <section className="page chat-home" aria-labelledby="chat-h">
      <header className="page-head">
        <h2 id="chat-h">Chat</h2>
        <p>Talk through the vault with other players. Be kind: every message can be reported.</p>
      </header>
      {dms && me && (
        <p className="row-actions">
          <Link className="btn btn-ghost btn-small" to="/messages">
            Messages
            {pending > 0 && <span className="chat-dot num">{pending}</span>}
          </Link>
        </p>
      )}
      {rooms.isPending && (
        <p className="empty" role="status">
          Loading rooms…
        </p>
      )}
      {rooms.isError && (
        <p className="note bad" role="alert">
          Couldn't load chat.{" "}
          <button type="button" className="btn-link" onClick={() => void rooms.refetch()}>
            Try again
          </button>
        </p>
      )}
      {rooms.data && (
        <>
          <h3 className="sub-head">Rooms</h3>
          <ul className="chat-rooms">
            {rooms.data.rooms.map((r) => (
              <Row key={r.id} r={r} unread={counts.get(r.id) ?? r.unread ?? 0} />
            ))}
          </ul>
          {mine.length > 0 && (
            <>
              <h3 className="sub-head">Yours</h3>
              <ul className="chat-rooms">
                {mine.map((r) => (
                  <Row key={r.id} r={r} unread={counts.get(r.id) ?? r.unread ?? 0} />
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {groups && me && (
        <>
          <h3 className="sub-head">Groups</h3>
          {making ? (
            <CreateGroup onDone={() => setMaking(false)} />
          ) : (
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setMaking(true)}>
              New group
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function ChatHomePage() {
  return (
    <ChatGate flag="chat" title="Chat" what="Chat">
      {(me) => <Home me={me} />}
    </ChatGate>
  );
}

/** A room that checks access first, so a refused room reads "Not available" and never loops reconnecting. */
export function RoomGate({ roomId, back }: { roomId: string; back?: string }) {
  const info = useRoomInfo(roomId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  if (info.isPending)
    return (
      <p className="empty" role="status">
        Opening…
      </p>
    );
  if (info.isError || !info.data)
    return (
      <section className="page">
        <header className="page-head">
          <h2>Not available</h2>
          <p>This room doesn't exist, or you can't open it.</p>
        </header>
        <p>
          <Link to="/chat">Back to chat</Link>
        </p>
      </section>
    );
  const r = info.data.room;
  const leave = async () => {
    // Public rooms keep their read marker in the browser; the server only has one for DMs and groups.
    if (roomId.startsWith("dm:") || roomId.startsWith("group:"))
      await chatCall(`/rooms/${encodeURIComponent(roomId)}/read`, "POST", { upto: r.head_seq }).catch(() => {});
    void qc.invalidateQueries({ queryKey: ["chat"] });
    navigate(back ?? "/chat");
  };
  return (
    <section className="page chat-page">
      <RoomView
        roomId={roomId}
        title={roomTitle(r)}
        header={
          <button type="button" className="btn-link chat-back" onClick={() => void leave()}>
            ← Back
          </button>
        }
      />
    </section>
  );
}

export function ChatRoomPage() {
  const { roomId = "" } = useParams();
  return (
    <ChatGate flag="chat" title="Chat" what="Chat">
      {() => <RoomGate roomId={roomId} />}
    </ChatGate>
  );
}
