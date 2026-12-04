// /messages: your DMs and a way to start one. /messages/requests: people who asked to message you.
// Rules (ADR 0015): a request is one message of up to 300 characters until the recipient accepts;
// declining is silent; every refusal reads "Not available".
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { CHAT_LIMITS, type ChatMessage, SYSTEM_SENDER } from "../../../../packages/shared/src/chat";
import { ChatError, type DmRequest, type DmState, chatCall, useRoomList, useUnread } from "./api";
import { roomPath, roomTitle } from "./ChatPage";
import { ChatGate } from "./Gate";
import { personName } from "./RoomView";

const fail = (e: unknown) => (e instanceof ChatError ? e.message : "Something went wrong. Try again.");

function NewDm({ who, onClose }: { who: string; onClose: () => void }) {
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["chat", "dm", who],
    queryFn: () => chatCall<{ room: string; state: DmState }>("/dm", "POST", { who }),
    retry: false,
  });
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const qc = useQueryClient();
  if (q.isPending)
    return (
      <p className="empty" role="status">
        Checking…
      </p>
    );
  if (q.isError || !q.data)
    return (
      <p className="note" role="status">
        Not available.{" "}
        <button type="button" className="btn-link" onClick={onClose}>
          Close
        </button>
      </p>
    );
  const { state, room } = q.data;
  if (state === "open") {
    navigate(roomPath({ id: room, kind: "dm" }), { replace: true });
    return null;
  }
  if (state === "request_received")
    return (
      <p className="note" role="status">
        Someone you asked already wrote to you first. <Link to="/messages/requests">See requests</Link>
      </p>
    );
  if (state === "request_sent" || sent)
    return (
      <p className="note" role="status">
        Request sent. They'll see it under Requests. You can write again once they accept.
      </p>
    );
  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      await chatCall("/dm/request", "POST", { who, text });
      setSent(true);
      void qc.invalidateQueries({ queryKey: ["chat"] });
    } catch (e) {
      setErr(fail(e));
    }
  }
  return (
    <form className="chat-sheet" onSubmit={(e) => void submit(e)}>
      <p className="fine">They don't take messages from everyone. Send one short message. They choose whether to reply.</p>
      <textarea
        aria-label="Message request"
        rows={3}
        maxLength={CHAT_LIMITS.requestTextMax}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Say who you are and why you're writing"
      />
      {err && (
        <p className="chat-error" role="alert">
          {err}
        </p>
      )}
      <div className="row-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={!text.trim()}>
          Send request
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={onClose}>
          Cancel
        </button>
        <span className="chat-count num">{CHAT_LIMITS.requestTextMax - text.length}</span>
      </div>
    </form>
  );
}

function Home({ me }: { me: string }) {
  const rooms = useRoomList(me);
  const unread = useUnread(me);
  const [params, setParams] = useSearchParams();
  const [to, setTo] = useState(params.get("to") ?? "");
  const [open, setOpen] = useState<string | null>(params.get("to"));
  const counts = new Map((unread.data?.rooms ?? []).map((u) => [u.room, u.unread]));
  const dms = (rooms.data?.mine ?? []).filter((r) => r.kind === "dm" && r.my_status === "active");
  const pending = unread.data?.requests ?? 0;
  const valid = to.trim().replace(/^@/, "").length >= 3 && to.trim() !== me;
  return (
    <section className="page chat-home" aria-labelledby="dm-h">
      <header className="page-head">
        <h2 id="dm-h">Messages</h2>
        <p>Private chats. Anyone can report a message, and you can block anyone.</p>
      </header>
      <p className="row-actions">
        <Link className="btn btn-ghost btn-small" to="/messages/requests">
          Requests
          {pending > 0 && <span className="chat-dot num">{pending}</span>}
        </Link>
        <Link className="btn btn-ghost btn-small" to="/chat">
          All rooms
        </Link>
      </p>
      <form
        className="chat-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          const who = to.trim().replace(/^@/, "");
          setOpen(who);
          setParams({ to: who });
        }}
      >
        <input
          aria-label="Who to message"
          placeholder="@handle or wallet address"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          spellCheck={false}
        />
        <button type="submit" className="btn btn-ghost btn-small" disabled={!valid}>
          New message
        </button>
      </form>
      {open && (
        <NewDm
          key={open}
          who={open}
          onClose={() => {
            setOpen(null);
            setParams({});
          }}
        />
      )}
      {rooms.isPending && (
        <p className="empty" role="status">
          Loading…
        </p>
      )}
      {rooms.isError && (
        <p className="note bad" role="alert">
          Couldn't load your messages.{" "}
          <button type="button" className="btn-link" onClick={() => void rooms.refetch()}>
            Try again
          </button>
        </p>
      )}
      {rooms.data && dms.length === 0 && <p className="empty">No messages yet. Start one above, or from a player's page.</p>}
      <ul className="chat-rooms">
        {dms.map((r) => {
          const n = counts.get(r.id) ?? r.unread ?? 0;
          return (
            <li key={r.id}>
              <Link to={roomPath(r)} className="chat-row-link">
                <span className="chat-row-main">
                  <span className="chat-row-title">{roomTitle(r)}</span>
                </span>
                {n > 0 && (
                  <span className="chat-dot num" role="img" aria-label={`${n} unread`}>
                    {n}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Request({ r, onDone }: { r: DmRequest; onDone: () => void }) {
  const navigate = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const first = useQuery({
    queryKey: ["chat", "request-text", r.room],
    queryFn: async () => {
      const h = await chatCall<{ messages: ChatMessage[] }>(`/rooms/${encodeURIComponent(r.room)}/history`);
      return h.messages.find((m) => m.from !== SYSTEM_SENDER)?.text ?? "";
    },
    retry: false,
  });
  async function answer(accept: boolean) {
    setErr(null);
    try {
      await chatCall(`/requests/${encodeURIComponent(r.room)}/${accept ? "accept" : "decline"}`, "POST");
      onDone();
      if (accept) navigate(roomPath({ id: r.room, kind: "dm" }));
    } catch (e) {
      setErr(fail(e));
    }
  }
  return (
    <li className="chat-request">
      <p className="chat-row-title">{personName(r.from)} wants to message you</p>
      <p className="chat-text">{first.data ?? (first.isError ? "Couldn't load the message." : "…")}</p>
      {err && (
        <p className="chat-error" role="alert">
          {err}
        </p>
      )}
      <div className="row-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={() => void answer(true)}>
          Accept
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => void answer(false)}>
          Decline
        </button>
      </div>
    </li>
  );
}

function Requests() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["chat", "requests"],
    queryFn: () => chatCall<{ requests: DmRequest[] }>("/requests"),
    refetchInterval: 30_000,
  });
  const done = () => void qc.invalidateQueries({ queryKey: ["chat"] });
  return (
    <section className="page chat-home" aria-labelledby="rq-h">
      <header className="page-head">
        <h2 id="rq-h">Message requests</h2>
        <p>These people aren't in your followers. Accepting opens a chat. Declining tells them nothing.</p>
      </header>
      <p>
        <Link to="/messages">← Messages</Link>
      </p>
      {q.isPending && (
        <p className="empty" role="status">
          Loading…
        </p>
      )}
      {q.isError && (
        <p className="note bad" role="alert">
          Couldn't load requests.{" "}
          <button type="button" className="btn-link" onClick={() => void q.refetch()}>
            Try again
          </button>
        </p>
      )}
      {q.data && q.data.requests.length === 0 && <p className="empty">No requests right now.</p>}
      <ul className="chat-rooms">
        {q.data?.requests.map((r) => (
          <Request key={r.room} r={r} onDone={done} />
        ))}
      </ul>
    </section>
  );
}

export function MessagesPage() {
  return (
    <ChatGate flag="chat_dms" title="Messages" what="Messages" needSession>
      {(me) => (me ? <Home me={me} /> : null)}
    </ChatGate>
  );
}

export function RequestsPage() {
  return (
    <ChatGate flag="chat_dms" title="Message requests" what="Message requests" needSession>
      {() => <Requests />}
    </ChatGate>
  );
}
