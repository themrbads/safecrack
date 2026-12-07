// /settings/safety: who you blocked, actions taken against you (and appeals), your sessions,
// the guidelines you accepted, and a download of your data.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { APPEAL_TEXT_MAX, APPEAL_WINDOW_DAYS } from "../../../../packages/shared/src/safety";
import { type AppealRow, type ModAction, REASON_LABELS, SafetyError, sapi, short, when } from "./api";
import { BlockButton } from "./BlockButton";
import "./safety.css";

interface Session {
  id: string;
  createdAt: number;
  lastSeen: number;
  current: boolean;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h3 className="sub-head" id={id}>
        {title}
      </h3>
      {children}
    </section>
  );
}

interface BlockEntry {
  wallet: string | null;
  ref?: string;
  createdAt: number;
}

function Blocks() {
  const queryClient = useQueryClient();
  const [list, setList] = useState<BlockEntry[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    sapi<{ blocks: BlockEntry[] }>("/blocks")
      .then((r) => setList(r.blocks))
      .catch((e) => setError(errText(e)));
  }, []);
  if (error) return <p className="note bad">{error}</p>;
  if (!list) return <p className="fine">Loading…</p>;
  if (!list.length) return <p className="empty">You haven't blocked anyone.</p>;
  return (
    <ul className="plain-list">
      {list.map((b) => {
        const target = b.ref ?? b.wallet;
        if (!target) return null;
        return (
          <li key={target} className="setting">
            <span className="num">{b.wallet ? short(b.wallet) : "Hidden wallet"}</span>
            <BlockButton
              target={target}
              blocked
              onChange={(on) => {
                if (on) return;
                setList((l) => l?.filter((x) => x !== b) ?? null);
                void queryClient.invalidateQueries({ queryKey: ["chat", "blocks"] });
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}

function AppealForm({ sanctionId, onDone }: { sanctionId: number; onDone: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="field"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await sapi("/appeals", "POST", { sanctionId, text: text.trim() });
          onDone();
        } catch (err) {
          setError(errText(err));
          setBusy(false);
        }
      }}
    >
      <label htmlFor={`ap-${sanctionId}`}>Why should this be reversed?</label>
      <textarea id={`ap-${sanctionId}`} rows={3} maxLength={APPEAL_TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)} />
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-small" disabled={!text.trim() || busy}>
        Send appeal
      </button>
    </form>
  );
}

function Actions() {
  const [data, setData] = useState<{ actions: ModAction[]; appeals: AppealRow[] } | null>(null);
  const [appealing, setAppealing] = useState<number | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    sapi<{ actions: ModAction[]; appeals: AppealRow[] }>("/me/safety")
      .then(setData)
      .catch((e) => setError(errText(e)));
  }, []);
  useEffect(load, [load]);
  if (error) return <p className="note bad">{error}</p>;
  if (!data) return <p className="fine">Loading…</p>;
  if (!data.actions.length) return <p className="empty">No moderator has acted on your account.</p>;
  const appeal = (id: number) => data.appeals.find((a) => a.sanctionId === id);
  return (
    <ul className="plain-list">
      {data.actions.map((a) => {
        const ap = appeal(a.id);
        return (
          <li key={a.id} className="action-card">
            <p>
              <b>{a.kind === "remove" ? "A post was removed" : a.kind === "warn" ? "Warning" : a.kind === "mute" ? "Muted" : "Banned"}</b>{" "}
              <span className="fine">
                for {REASON_LABELS[a.reason]?.toLowerCase() ?? a.reason} · {when(a.createdAt)}
                {a.expiresAt ? ` · until ${when(a.expiresAt)}` : ""}
                {a.liftedAt ? " · lifted" : ""}
              </span>
            </p>
            {ap ? (
              <p className="fine" role="status">
                Appeal{" "}
                {ap.status === "open"
                  ? "sent. A second moderator will look."
                  : ap.status === "reversed"
                    ? "accepted. The action was reversed."
                    : "reviewed. The action stands."}
              </p>
            ) : a.liftedAt ? null : appealing === a.id ? (
              <AppealForm
                sanctionId={a.id}
                onDone={() => {
                  setAppealing(null);
                  load();
                }}
              />
            ) : Date.now() / 1000 - a.createdAt > APPEAL_WINDOW_DAYS * 86_400 ? (
              <p className="fine">The {APPEAL_WINDOW_DAYS} days to appeal this have passed.</p>
            ) : (
              <>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => setAppealing(a.id)}>
                  Appeal
                </button>
                <p className="fine">You can appeal for {APPEAL_WINDOW_DAYS} days.</p>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Sessions() {
  const [list, setList] = useState<Session[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    sapi<{ sessions: Session[] }>("/me/sessions")
      .then((r) => setList(r.sessions))
      .catch((e) => setError(errText(e)));
  }, []);
  useEffect(load, [load]);
  if (error) return <p className="note bad">{error}</p>;
  if (!list) return <p className="fine">Loading…</p>;
  return (
    <>
      <ul className="plain-list">
        {list.map((s) => (
          <li key={s.id} className="setting">
            <span>
              {s.current ? <b>This device</b> : "Another device"}
              <span className="fine"> · last used {when(s.lastSeen)}</span>
            </span>
            {!s.current && (
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => sapi(`/me/sessions/${s.id}`, "DELETE").then(load, (e) => setError(errText(e)))}
              >
                Sign out
              </button>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn-ghost"
        onClick={() =>
          sapi("/me/sessions/sign-out-all", "POST").then(
            () => location.reload(),
            (e) => setError(errText(e)),
          )
        }
      >
        Sign out everywhere
      </button>
    </>
  );
}

function DataExport() {
  const [state, setState] = useState<"idle" | "busy">("idle");
  const [error, setError] = useState("");
  return (
    <>
      <p className="fine">
        Everything tied to you that Safecrack keeps for safety: blocks, reports you sent, actions against you, appeals, sessions. One
        download a day.
      </p>
      <button
        type="button"
        className="btn btn-ghost"
        disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          setError("");
          try {
            const out: Record<string, unknown[]> = {};
            let cursor: string | null = null;
            do {
              const page: { source: string; rows: unknown[]; next: string | null } = await sapi(
                `/me/data-export${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
              );
              out[page.source] = [...(out[page.source] ?? []), ...page.rows];
              cursor = page.next;
            } while (cursor);
            const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = "safecrack-my-data.json";
            a.click();
            URL.revokeObjectURL(url);
          } catch (e) {
            setError(
              e instanceof SafetyError && e.status === 429 ? "You already downloaded your data today. Try again tomorrow." : errText(e),
            );
          } finally {
            setState("idle");
          }
        }}
      >
        {state === "busy" ? "Preparing…" : "Download my data"}
      </button>
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function SafetySettings() {
  return (
    <section className="page safety" aria-labelledby="ss-h">
      <header className="page-head">
        <h2 id="ss-h">Safety</h2>
        <p>
          Who you've blocked, what moderators did on your account, and where you're signed in. Read the{" "}
          <Link to="/guidelines">guidelines</Link>.
        </p>
      </header>
      <Section id="ss-blocks" title="Blocked players">
        <Blocks />
      </Section>
      <Section id="ss-actions" title="Moderator actions and appeals">
        <Actions />
      </Section>
      <Section id="ss-sessions" title="Where you're signed in">
        <Sessions />
      </Section>
      <Section id="ss-data" title="Your data">
        <DataExport />
      </Section>
    </section>
  );
}
