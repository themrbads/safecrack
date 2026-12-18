// /mod: the moderator console, behind the `moderation_tools` flag. The flag only hides the page;
// every action is checked again by the server against the moderators table and scope roles.
import type { AiNote } from "@safecrack/shared";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { REASON_CODES } from "../../../../packages/shared/src/safety";
import { useFlag } from "../../lib/flags";
import { ModAiRow, useAiNotes } from "../aicommunity/ModAiRow";
import { type AppealQueueItem, type LogEntry, type QueueItem, REASON_LABELS, sapi, short, when } from "./api";
import "./safety.css";

const UNDO_SECS = 600;
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

type Tab = "queue" | "appeals" | "log";

function QueueCard({
  item,
  aiNote,
  onDone,
  onUndo,
}: {
  item: QueueItem;
  aiNote?: AiNote;
  onDone: () => void;
  onUndo: (logId: number) => void;
}) {
  const [reason, setReason] = useState(Object.keys(item.reasons)[0] ?? "spam");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="mod-card">
      <header className="mod-card-head">
        <b>
          {item.openReports} {item.openReports === 1 ? "report" : "reports"}
        </b>
        {item.held && <span className="chip chip-locked">Held</span>}
        <span className="fine">
          {item.targetKind} · {item.scope} · by {short(item.author)} · first {when(item.firstAt)}
        </span>
      </header>
      <blockquote className="mod-text">{item.snapshot?.text ?? "(no text saved)"}</blockquote>
      <p className="fine">
        {Object.entries(item.reasons)
          .map(([r, n]) => `${REASON_LABELS[r] ?? r} ×${n}`)
          .join(" · ")}
        {item.labels.length > 0 && ` · flagged: ${item.labels.join(", ")}`}
      </p>
      {item.notes.map((n) => (
        <p key={n} className="fine">
          “{n}”
        </p>
      ))}
      <ModAiRow note={aiNote} />
      <div className="mod-actions">
        <label className="visually-hidden" htmlFor={`r-${item.targetId}`}>
          Reason
        </label>
        <select id={`r-${item.targetId}`} value={reason} onChange={(e) => setReason(e.target.value)}>
          {REASON_CODES.map((r) => (
            <option key={r} value={r}>
              {REASON_LABELS[r]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-primary btn-small"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const r = await sapi<{ logId: number }>("/admin/moderation/remove", "POST", {
                targetKind: item.targetKind,
                targetId: item.targetId,
                reason,
              });
              onUndo(r.logId);
              onDone();
            })
          }
        >
          Remove
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-small"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await sapi(`/admin/moderation/targets/${item.targetKind}/${encodeURIComponent(item.targetId)}/resolve`, "POST", {
                status: "dismissed",
                reason: "no_violation",
              });
              onDone();
            })
          }
        >
          Dismiss
        </button>
        {item.author && (
          <button
            type="button"
            className="btn btn-ghost btn-small"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await sapi("/admin/moderation/sanctions", "POST", {
                  targetKind: item.targetKind,
                  targetId: item.targetId,
                  kind: "mute",
                  reason,
                  duration: "1h",
                });
                onDone();
              })
            }
          >
            Mute author 1h
          </button>
        )}
      </div>
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function AppealCard({ item, onDone }: { item: AppealQueueItem; onDone: () => void }) {
  const [error, setError] = useState("");
  const decide = async (outcome: "upheld" | "reversed") => {
    setError("");
    try {
      await sapi(`/admin/moderation/appeals/${item.id}/decide`, "POST", { outcome });
      onDone();
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <li className="mod-card">
      <header className="mod-card-head">
        <b>{item.sanction.kind}</b>
        <span className="fine">
          {REASON_LABELS[item.sanction.reason] ?? item.sanction.reason} · {short(item.wallet)} · {when(item.createdAt)}
        </span>
      </header>
      {item.sanction.snapshot?.text && <blockquote className="mod-text">{item.sanction.snapshot.text}</blockquote>}
      <p>
        <b>Their appeal:</b> {item.text}
      </p>
      <div className="mod-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={() => decide("reversed")}>
          Reverse
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => decide("upheld")}>
          Keep action
        </button>
      </div>
      <p className="fine">A different moderator than the one who acted has to decide.</p>
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function ModConsole() {
  const [role, setRole] = useState<string | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("queue");
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [appeals, setAppeals] = useState<AppealQueueItem[] | null>(null);
  const [log, setLog] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState("");
  const [undo, setUndo] = useState<{ logId: number; at: number } | null>(null);
  const aiNotes = useAiNotes(queue);

  useEffect(() => {
    sapi<{ role: string | null }>("/admin/moderation/me")
      .then((r) => setRole(r.role))
      .catch(() => setRole(null));
  }, []);

  const load = useCallback((which: Tab) => {
    setError("");
    const path = { queue: "/admin/moderation/queue", appeals: "/admin/moderation/appeals", log: "/admin/moderation/log" }[which];
    sapi<{ items: never[] }>(path)
      .then((r) => (which === "queue" ? setQueue(r.items) : which === "appeals" ? setAppeals(r.items) : setLog(r.items)))
      .catch((e) => setError(errText(e)));
  }, []);
  useEffect(() => {
    if (role) load(tab);
  }, [role, tab, load]);

  if (role === undefined) return <p className="fine">Loading…</p>;
  if (!role)
    return (
      <p className="empty" role="status">
        This page is for moderators. <Link to="/">Back to the open vault</Link>
      </p>
    );

  const undoNow = async (logId: number) => {
    try {
      await sapi(`/admin/moderation/undo/${logId}`, "POST");
      setUndo(null);
      load(tab);
    } catch (e) {
      setError(errText(e));
    }
  };

  return (
    <>
      <div className="seg" role="radiogroup" aria-label="Moderation view">
        {(["queue", "appeals", "log"] as const).map((t) => (
          <label key={t}>
            <input type="radio" name="mod-tab" checked={tab === t} onChange={() => setTab(t)} />
            <span>{t === "queue" ? "Reports" : t === "appeals" ? "Appeals" : "Log"}</span>
          </label>
        ))}
      </div>
      {undo && Date.now() - undo.at < UNDO_SECS * 1000 && (
        <p className="note" role="status">
          Removed.{" "}
          <button type="button" className="btn-link" onClick={() => undoNow(undo.logId)}>
            Undo
          </button>{" "}
          (10 minutes)
        </p>
      )}
      {error && (
        <p className="note bad" role="alert">
          {error}
        </p>
      )}
      {tab === "queue" &&
        (queue?.length === 0 ? (
          <p className="empty">Nothing to review.</p>
        ) : (
          <ul className="plain-list mod-list" aria-label="Reported items">
            {queue?.map((i) => (
              <QueueCard
                key={`${i.targetKind}:${i.targetId}`}
                item={i}
                aiNote={aiNotes.get(`${i.targetKind}:${i.targetId}`)}
                onDone={() => load("queue")}
                onUndo={(logId) => setUndo({ logId, at: Date.now() })}
              />
            ))}
          </ul>
        ))}
      {tab === "appeals" &&
        (appeals?.length === 0 ? (
          <p className="empty">No open appeals.</p>
        ) : (
          <ul className="plain-list mod-list" aria-label="Open appeals">
            {appeals?.map((a) => (
              <AppealCard key={a.id} item={a} onDone={() => load("appeals")} />
            ))}
          </ul>
        ))}
      {tab === "log" && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Target</th>
                <th>Reason</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {log?.map((l) => (
                <tr key={l.id}>
                  <td>{when(l.createdAt)}</td>
                  <td className="num">{short(l.actor)}</td>
                  <td>{l.action}</td>
                  <td>
                    {l.targetKind} {short(l.targetId)}
                  </td>
                  <td>{REASON_LABELS[l.reason] ?? l.reason}</td>
                  <td>
                    {Date.now() / 1000 - l.createdAt < UNDO_SECS && !l.undoOf && !l.action.startsWith("undo") && (
                      <button type="button" className="btn-link" onClick={() => undoNow(l.id)}>
                        Undo
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ModPage() {
  const on = useFlag("moderation_tools");
  if (!on) return <Navigate />;
  return (
    <section className="page mod" aria-labelledby="mod-h">
      <header className="page-head">
        <h2 id="mod-h">Moderation</h2>
        <p>Reports, appeals and the log. Every action is recorded with your name on it.</p>
      </header>
      <ModConsole />
    </section>
  );
}

/** With the flag off /mod doesn't exist: same as any unknown path. */
function Navigate() {
  return (
    <section className="page" aria-labelledby="nf-h">
      <header className="page-head">
        <h2 id="nf-h">Not found</h2>
        <p>
          <Link to="/">Back to the open vault</Link>
        </p>
      </header>
    </section>
  );
}
