// Private groups: create sheet, the group page (room plus manage sheet), invite answers.
// Rules (ADR 0015): 5 owned per player, 50 members, 20 invites a day. Roles: owner, admin, member.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CHAT_LIMITS } from "../../../../packages/shared/src/chat";
import { ChatError, type GroupInfo, type GroupMember, chatCall } from "./api";
import { ChatGate } from "./Gate";
import { RoomView, nameOf } from "./RoomView";

const fail = (e: unknown) => (e instanceof ChatError ? e.message : "Something went wrong. Try again.");

export function CreateGroup({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const out = await chatCall<{ group: { id: string } }>("/groups", "POST", { name, about: about || undefined });
      onDone();
      navigate(`/groups/${encodeURIComponent(out.group.id)}`);
    } catch (e) {
      setErr(fail(e));
      setBusy(false);
    }
  }
  return (
    <form className="chat-sheet" onSubmit={(e) => void submit(e)}>
      <label className="chat-field">
        <span className="label">Group name</span>
        <input value={name} maxLength={CHAT_LIMITS.groupNameMax} onChange={(e) => setName(e.target.value)} required />
      </label>
      <label className="chat-field">
        <span className="label">About (optional)</span>
        <input value={about} maxLength={CHAT_LIMITS.groupAboutMax} onChange={(e) => setAbout(e.target.value)} />
      </label>
      {err && (
        <p className="chat-error" role="alert">
          {err}
        </p>
      )}
      <div className="row-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy || !name.trim()}>
          Create group
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Manage({ id, info, me, onChange }: { id: string; info: GroupInfo; me: GroupMember; onChange: () => void }) {
  const [who, setWho] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const navigate = useNavigate();
  const staff = me.role === "owner" || me.role === "admin";
  async function run(fn: () => Promise<unknown>, ok?: string) {
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg(ok);
      onChange();
    } catch (e) {
      setMsg(fail(e));
    }
  }
  return (
    <section className="chat-sheet" aria-label="Manage group">
      <p className="fine">
        {info.group.about ?? "No description."} {info.members.filter((m) => m.status === "active").length} members.
      </p>
      <ul className="chat-members">
        {info.members.map((m) => (
          <li key={m.wallet}>
            <span>
              {nameOf(m.wallet)} <span className="fine">{m.status === "invited" ? "invited" : m.role}</span>
            </span>
            {me.role === "owner" && m.wallet !== me.wallet && m.status === "active" && (
              <span className="row-actions">
                <button
                  type="button"
                  className="btn-link"
                  onClick={() =>
                    void run(() =>
                      chatCall(`/groups/${id}/members/${m.wallet}/role`, "POST", { role: m.role === "admin" ? "member" : "admin" }),
                    )
                  }
                >
                  {m.role === "admin" ? "Make member" : "Make admin"}
                </button>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => void run(() => chatCall(`/groups/${id}/transfer/${m.wallet}`, "POST"))}
                >
                  Make owner
                </button>
              </span>
            )}
            {staff && m.wallet !== me.wallet && m.role !== "owner" && (
              <button
                type="button"
                className="btn-link"
                onClick={() => void run(() => chatCall(`/groups/${id}/members/${m.wallet}/remove`, "POST"))}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {staff && (
        <form
          className="chat-row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await chatCall(`/groups/${id}/invite`, "POST", { who: who.trim() });
              setWho("");
            }, "Invite sent.");
          }}
        >
          <input
            aria-label="Wallet or handle to invite"
            placeholder="Wallet or handle"
            value={who}
            onChange={(e) => setWho(e.target.value)}
          />
          <button type="submit" className="btn btn-ghost btn-small" disabled={who.trim().length < 3}>
            Invite
          </button>
        </form>
      )}
      {msg && (
        <p className="fine" role="status">
          {msg}
        </p>
      )}
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={() =>
          void run(async () => {
            await chatCall(`/groups/${id}/leave`, "POST");
            navigate("/chat");
          })
        }
      >
        Leave group
      </button>
    </section>
  );
}

function Group({ id }: { id: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["chat", "group", id],
    queryFn: () => chatCall<GroupInfo>(`/groups/${encodeURIComponent(id)}`),
    retry: false,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["chat"] });
  const [err, setErr] = useState<string | null>(null);
  if (q.isPending)
    return (
      <p className="empty" role="status">
        Opening…
      </p>
    );
  if (q.isError || !q.data)
    return (
      <section className="page">
        <header className="page-head">
          <h2>Not available</h2>
          <p>This group doesn't exist, or you aren't in it.</p>
        </header>
        <p>
          <Link to="/chat">Back to chat</Link>
        </p>
      </section>
    );
  const { group, me } = q.data;
  if (me?.status === "invited")
    return (
      <section className="page">
        <header className="page-head">
          <h2>{group.name}</h2>
          <p>{nameOf(group.owner)} invited you to this group.</p>
        </header>
        <div className="row-actions">
          {(["accept", "decline"] as const).map((a) => (
            <button
              key={a}
              type="button"
              className={a === "accept" ? "btn btn-primary" : "btn btn-ghost"}
              onClick={() => void chatCall(`/groups/${encodeURIComponent(id)}/${a}`, "POST").then(refresh, (e) => setErr(fail(e)))}
            >
              {a === "accept" ? "Join" : "Decline"}
            </button>
          ))}
        </div>
        {err && (
          <p className="chat-error" role="alert">
            {err}
          </p>
        )}
      </section>
    );
  return (
    <section className="page chat-page">
      <RoomView
        roomId={q.data.room}
        title={group.name}
        header={
          <>
            <Link className="btn-link chat-back" to="/chat">
              ← Back
            </Link>
            {me && (
              <button type="button" className="btn-link chat-manage" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? "Close" : "Members"}
              </button>
            )}
          </>
        }
      />
      {open && me && <Manage id={id} info={q.data} me={me} onChange={refresh} />}
    </section>
  );
}

export function GroupPage() {
  const { id = "" } = useParams();
  return (
    <ChatGate flag="chat_groups" title="Group" what="Groups" needSession>
      {() => <Group id={id} />}
    </ChatGate>
  );
}
