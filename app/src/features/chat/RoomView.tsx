// One chat room: header, banners, message list and composer. Used by the dock on the vault page
// and by /chat/:roomId, /messages/:roomId and /groups/:id.
import "./chat.css";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { CHAT_LIMITS, type ChatMessage, SYSTEM_SENDER } from "../../../../packages/shared/src/chat";
import { clock, short } from "../../lib/format";
import {
  ChatError,
  type ChatPerson,
  SEND_ERRORS,
  addAliasBlock,
  chatCall,
  readAliasBlocks,
  reportMessage,
  saveLocalRead,
  useBlocked,
  useSession,
} from "./api";
import { type ChatRoomHandle, useChatRoom } from "./useChatRoom";

const BANNERS: Record<string, string> = {
  connecting: "Connecting…",
  reconnecting: "Reconnecting. Your message will go out when it's back.",
  polling: "Live updates are down. Checking for new messages every few seconds.",
  offline: "You're offline. Your message will go out when you're back.",
};

/** How a person is shown: @handle, else display name, else a short wallet when they show it. */
export function personName(p: Pick<ChatPerson, "handle" | "name" | "wallet"> | null | undefined): string {
  if (p?.handle) return `@${p.handle}`;
  if (p?.name) return p.name;
  return p?.wallet ? short(p.wallet) : "A player";
}

/** Name shown for a message's author (the id is a wallet, or a per-room alias for a hidden one). */
export function nameOf(m: Pick<ChatMessage, "from" | "author">): string {
  if (m.from === SYSTEM_SENDER) return "Safecrack";
  if (m.author?.handle) return `@${m.author.handle}`;
  if (m.author?.name) return m.author.name;
  return m.from.startsWith("~") ? "A player" : short(m.from);
}

/** Report a message. TODO(chat-shim): replace with `ReportButton` from features/safety (moderation). */
function ReportMessage({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "sending" | "done" | "failed">("idle");
  async function report() {
    setState("sending");
    try {
      await reportMessage(id);
      setState("done");
    } catch {
      setState("failed");
    }
  }
  if (state === "done") return <span className="chat-quiet">Reported</span>;
  return (
    <button type="button" className="btn-link chat-act" onClick={() => void report()} disabled={state === "sending"}>
      {state === "failed" ? "Couldn't report. Retry" : "Report"}
    </button>
  );
}

function Bubble({
  m,
  mine,
  quoted,
  canWrite,
  onReply,
  onDelete,
  onBlock,
  seen,
}: {
  m: ChatMessage;
  mine: boolean;
  quoted: ChatMessage | undefined;
  canWrite: boolean;
  onReply: (m: ChatMessage) => void;
  onDelete: (m: ChatMessage) => void;
  onBlock: (m: ChatMessage) => void;
  seen: boolean;
}) {
  if (m.from === SYSTEM_SENDER)
    return (
      <li className="chat-system" data-seq={m.seq}>
        {m.text}
      </li>
    );
  if (m.deleted)
    return (
      <li className="chat-msg chat-gone" data-seq={m.seq}>
        Message removed
      </li>
    );
  return (
    <li className={`chat-msg${mine ? " mine" : ""}`} data-seq={m.seq}>
      <div className="chat-meta">
        <span className="chat-name">{mine ? "You" : nameOf(m)}</span>
        <time className="chat-time num">{clock(m.at)}</time>
      </div>
      {quoted && (
        <blockquote className="chat-quote">
          <span className="chat-name">{quoted.from === m.from ? "" : nameOf(quoted)}</span>{" "}
          {quoted.deleted ? "Message removed" : quoted.text.slice(0, 80)}
        </blockquote>
      )}
      <p className="chat-text">{m.text}</p>
      <div className="chat-acts">
        {canWrite && (
          <button type="button" className="btn-link chat-act" onClick={() => onReply(m)}>
            Reply
          </button>
        )}
        {mine ? (
          <button type="button" className="btn-link chat-act" onClick={() => onDelete(m)}>
            Delete
          </button>
        ) : (
          <>
            <ReportMessage id={m.id} />
            <button type="button" className="btn-link chat-act" onClick={() => onBlock(m)}>
              Block
            </button>
          </>
        )}
        {mine && seen && <span className="chat-quiet">Seen</span>}
      </div>
    </li>
  );
}

function Composer({
  room,
  replyTo,
  clearReply,
  disabledNote,
}: {
  room: ChatRoomHandle;
  replyTo: ChatMessage | null;
  clearReply: () => void;
  disabledNote: ReactNode;
}) {
  const [text, setText] = useState("");
  const [local, setLocal] = useState<string | null>(null);
  const remaining = CHAT_LIMITS.textMax - text.length;
  // A send that went through clears the box; one that failed keeps it so nothing is lost.
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !room.pending && !room.lastError) setText("");
    wasPending.current = !!room.pending;
  }, [room.pending, room.lastError]);

  if (disabledNote) return <div className="chat-composer chat-off">{disabledNote}</div>;
  const error = local ?? (room.lastError ? (SEND_ERRORS[room.lastError.code] ?? "That didn't send.") : null);

  function submit() {
    if (!text.trim() || room.pending) return;
    const r = room.send(text, replyTo?.seq);
    if (r && !r.ok) setLocal(SEND_ERRORS[r.reason] ?? "That didn't send.");
    else {
      setLocal(null);
      clearReply();
    }
  }
  return (
    <form
      className="chat-composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {replyTo && (
        <div className="chat-replying">
          <span>
            Replying to {nameOf(replyTo)}: {replyTo.text.slice(0, 60)}
          </span>
          <button type="button" className="btn-link" onClick={clearReply}>
            Cancel
          </button>
        </div>
      )}
      {room.held.map((h) => (
        <p key={h.id} className="note" role="status">
          Your message is being reviewed. Only you can see it for now.
        </p>
      ))}
      {error && (
        <p className="chat-error" role="alert">
          {error}
          {room.lastError?.code === "guidelines" && (
            <>
              {" "}
              {/* TODO(chat-shim): useGuidelinesGate() from features/safety once the screen lands. */}
              <Link to="/guidelines">Read them</Link>
            </>
          )}
        </p>
      )}
      <div className="chat-row">
        <textarea
          aria-label="Message"
          rows={1}
          value={text}
          placeholder="Say something"
          onChange={(e) => {
            setText(e.target.value);
            setLocal(null);
            room.keystroke();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button type="submit" className="btn btn-primary" disabled={!text.trim() || !!room.pending || remaining < 0}>
          {room.pending ? "Sending…" : "Send"}
        </button>
      </div>
      <div className="chat-foot">
        <span className={`chat-count num${remaining < 0 ? " over" : ""}`} aria-live="off">
          {remaining}
        </span>
        {room.pending && (
          <button type="button" className="btn-link" onClick={room.cancelPending}>
            Cancel send
          </button>
        )}
      </div>
    </form>
  );
}

/** A typing frame carries ids; the name is whatever the room last showed for that id. */
function typingName(id: string, messages: ChatMessage[]): string {
  const m = [...messages].reverse().find((x) => x.from === id);
  return m ? nameOf(m) : "Someone";
}

export interface RoomViewProps {
  roomId: string;
  title?: string;
  /** Something above the list (a back link, group actions). */
  header?: ReactNode;
  /** Smaller layout for the dock. */
  compact?: boolean;
  /** Called with a refusal note when the room can't be read. */
  onRefused?: () => void;
  /** Spectator view: receives each 5 s window of reaction counts, and the handle that sends one. */
  spectator?: { onReactions: (counts: Record<string, number>) => void; sender: { current: ((emoji: string) => boolean) | null } };
  /** Replaces "Sign in to join the chat." for signed-out viewers. */
  signInText?: string;
}

export function RoomView({ roomId, title, header, compact, spectator, signInText }: RoomViewProps) {
  const room = useChatRoom(roomId, { onReactions: spectator?.onReactions });
  if (spectator) spectator.sender.current = room.react;
  const session = useSession();
  const viewer = session.data ?? null;
  const me = room.you ?? viewer;
  const blocked = useBlocked(viewer);
  const [aliases, setAliases] = useState(() => readAliasBlocks(viewer, roomId));
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [fault, setFault] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const stick = useRef(true);
  const [more, setMore] = useState(false);

  useEffect(() => setAliases(readAliasBlocks(viewer, roomId)), [viewer, roomId]);

  const hidden = new Set(aliases.filter(({ ref }) => !blocked.activeRefs || blocked.activeRefs.has(ref)).map(({ alias }) => alias));
  const visible = room.messages.filter((m) => !blocked.wallets.has(m.from) && !hidden.has(m.from));
  const bySeq = new Map(room.messages.map((m) => [m.seq, m]));
  const lastSeen = Math.max(
    0,
    ...Object.entries(room.reads)
      .filter(([w]) => w !== me)
      .map(([, s]) => s),
  );

  const tick = room.messages.length + (room.pending ? 1 : 0);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else if (tick) setMore(true);
  }, [tick]);

  useEffect(() => {
    if (room.lastSeq && document.visibilityState === "visible") {
      room.markRead(room.lastSeq);
      // Public rooms keep no marker on the server, so the browser keeps its own.
      saveLocalRead(roomId, room.lastSeq);
    }
  });

  function onScroll() {
    const el = list.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (stick.current) setMore(false);
  }

  async function remove(m: ChatMessage) {
    setFault(null);
    try {
      await chatCall(`/rooms/${encodeURIComponent(roomId)}/messages/${m.seq}`, "DELETE");
    } catch (e) {
      setFault(e instanceof ChatError ? e.message : "Couldn't delete that.");
    }
  }

  /** Blocks the author of a message by the message, so a hidden wallet is never looked up. */
  async function block(m: ChatMessage) {
    setFault(null);
    try {
      const { ref } = await chatCall<{ ref?: string }>(`/rooms/${encodeURIComponent(roomId)}/messages/${m.seq}/block`, "POST", {});
      if (viewer && ref) {
        blocked.remember({ wallet: m.from.startsWith("~") ? null : m.from, ref });
        setAliases(addAliasBlock(viewer, roomId, { alias: m.from, ref }));
      }
    } catch (e) {
      setFault(e instanceof ChatError ? e.message : "Couldn't block them.");
    }
  }

  const banner = BANNERS[room.status];
  const closed = room.roomStatus === "closed";
  let note: ReactNode = null;
  if (!me)
    note = (
      <>
        {signInText ?? "Sign in to join the chat."} <Link to="/you">Open You</Link>
      </>
    );
  else if (closed) note = "This room is closed.";
  else if (room.readOnly || room.roomStatus === "locked") note = "This room is read-only right now.";
  else if (!room.canWrite && room.status === "live") note = "You can read this room but not post in it.";

  return (
    <section className={`chat-room${compact ? " compact" : ""}`} aria-label={title ?? "Chat"}>
      <header className="chat-head">
        {header}
        {title && <h3 className="chat-title">{title}</h3>}
        <span className="chat-online fine" aria-live="polite">
          {room.status === "live" ? `${room.online} here` : ""}
        </span>
      </header>
      {banner && (
        <p className="note chat-banner" role="status">
          {banner}
        </p>
      )}
      {room.pinned && <p className="chat-pinned">📌 {room.pinned.text}</p>}
      <div className="chat-scroll">
        {room.hasOlder && (
          <button type="button" className="btn btn-ghost btn-small chat-older" onClick={() => void room.loadOlder()}>
            Earlier messages
          </button>
        )}
        <ul className="chat-list" role="log" aria-live="polite" aria-relevant="additions" ref={list} onScroll={onScroll}>
          {visible.length === 0 && (
            <li className="empty chat-empty">{room.status === "live" ? "No messages yet. Say hi." : "Nothing here yet."}</li>
          )}
          {visible.map((m) => (
            <Bubble
              key={m.seq}
              m={m}
              mine={!!me && m.from === me}
              quoted={m.reply_to ? bySeq.get(m.reply_to) : undefined}
              canWrite={room.canWrite}
              onReply={(x) => setReplyTo(x)}
              onDelete={(x) => void remove(x)}
              onBlock={(x) => void block(x)}
              seen={room.receipts && m.seq <= lastSeen}
            />
          ))}
        </ul>
        {more && (
          <button
            type="button"
            className="btn btn-primary btn-small chat-new"
            onClick={() => {
              stick.current = true;
              setMore(false);
              if (list.current) list.current.scrollTop = list.current.scrollHeight;
            }}
          >
            New messages
          </button>
        )}
      </div>
      {room.typing.length > 0 && (
        <p className="fine chat-typing" aria-live="polite">
          {room.typing.length === 1 ? `${typingName(room.typing[0] as string, room.messages)} is typing…` : "Several people are typing…"}
        </p>
      )}
      {fault && (
        <p className="chat-error" role="alert">
          {fault}
        </p>
      )}
      <Composer room={room} replyTo={replyTo} clearReply={() => setReplyTo(null)} disabledNote={note} />
    </section>
  );
}
