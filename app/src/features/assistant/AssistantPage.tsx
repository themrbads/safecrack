// /assistant: ask about your own calls, a past vault or the rules. It calls the stats code as
// tools and cites what came back; it explains, it never predicts. Behind the `ai_assistant` flag
// (the Worker also needs FEATURE_AI=on). Words: vault, pot, call, ticket.

import { AI_LIMITS } from "@safecrack/shared/ai";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { track } from "../../lib/analytics";
import { useFlag } from "../../lib/flags";
import { Placeholder } from "../placeholders/Placeholder";
import { type AskReply, assistantApi, base, failureText } from "./api";
import { loadLog, type Message, saveLog } from "./log";
import "./assistant.css";

const STARTERS = {
  signedIn: [
    "How accurate have my SOL predictions been?",
    "What is my longest winning streak?",
    "How has my performance changed this month?",
    "How often do I disagree with the crowd?",
    "What are my strongest prediction categories?",
    "How does a vault work?",
  ],
  visitor: ["How does a vault work?", "How much does a ticket cost?", "What does tailing mean?", "What happens when nobody wins?"],
} as const;

/** Where a citation chip leads, and what it says. Rules answers have no page to open. */
const SOURCES: Record<string, { label: string; to?: string }> = {
  get_my_stats: { label: "Your stats", to: "/me/stats" },
  get_my_streaks: { label: "Your streaks", to: "/me/stats" },
  get_my_history: { label: "Your history", to: "/me/stats" },
  get_strengths: { label: "Your strengths", to: "/me/stats" },
  compare_me_to_crowd: { label: "You and the crowd", to: "/insights" },
  search_rounds: { label: "Past vaults", to: "/insights" },
  get_round: { label: "Vault" },
  get_rules: { label: "The rules" },
  get_market_brief: { label: "Market brief" },
  get_discussion_digest: { label: "Discussion digest" },
};

const KIND_NOTE: Partial<Record<AskReply["mode"], string>> = {
  faq: "From the rules",
  template: "Plain data, no assistant text",
  cached: "Same answer as a few minutes ago",
};

const id = () => Math.random().toString(36).slice(2, 10);
const when = (secs: number) => new Date(secs * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function Sources({ reply }: { reply: AskReply }) {
  const seen = new Set<string>();
  const chips = reply.citations
    .map((c) => {
      const src = SOURCES[c.tool] ?? { label: c.tool };
      const label = c.tool === "get_round" && c.ref ? `Vault #${c.ref}` : src.label;
      const to = c.tool === "get_round" && c.ref ? `/vault/${c.ref}` : src.to;
      return { key: `${label}|${to}`, label, to };
    })
    .filter((c) => !seen.has(c.key) && !!seen.add(c.key));
  if (chips.length === 0) return null;
  return (
    <ul className="as-cites" aria-label="Where this came from">
      {chips.map((c) => (
        <li key={c.key}>
          {c.to ? (
            <Link className="as-chip" to={c.to}>
              {c.label}
            </Link>
          ) : (
            <span className="as-chip as-chip-still">{c.label}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Reply({ reply }: { reply: AskReply }) {
  const soft = reply.mode === "resting" || reply.mode === "over_cap";
  if (reply.mode === "error") {
    return (
      <p className="note bad" role="alert">
        {reply.answer}
      </p>
    );
  }
  return (
    <div className={`as-card ${soft ? "as-soft" : ""}`}>
      <p className="as-text">{reply.answer}</p>
      {reply.caveat && <p className="fine">{reply.caveat}</p>}
      <Sources reply={reply} />
      {!soft && reply.mode !== "refusal" && (
        <p className="fine as-meta">
          {KIND_NOTE[reply.mode] ? `${KIND_NOTE[reply.mode]} · ` : ""}As of {when(reply.asOf)}
        </p>
      )}
    </div>
  );
}

function Thinking() {
  return (
    <div className="as-card as-thinking" role="status" aria-label="The assistant is looking at your data">
      <span className="as-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="fine">Looking at your tickets…</span>
    </div>
  );
}

export function AssistantPage() {
  const on = useFlag("ai_assistant");
  if (!on) return <Placeholder title="Ask" what="The assistant" />;
  return <Chat />;
}

function Chat() {
  const [params] = useSearchParams();
  const [log, setLog] = useState<Message[]>(loadLog);
  const [text, setText] = useState(() => (params.get("q") ?? "").slice(0, AI_LIMITS.questionChars));
  const field = useId();
  const end = useRef<HTMLDivElement>(null);
  const status = useQuery({ queryKey: ["assistant", "status"], queryFn: assistantApi.status, enabled: !!base(), staleTime: 30_000 });
  const [quota, setQuota] = useState<{ used: number; limit: number } | null>(null);
  const q = quota ?? status.data?.quota ?? null;
  const signedIn = status.data?.signedIn ?? false;
  const chars = status.data?.questionChars ?? AI_LIMITS.questionChars;
  const resting = status.data?.resting ?? false;

  useEffect(() => saveLog(log), [log]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [log.length]);

  const ask = useMutation({
    mutationFn: (question: string) => assistantApi.ask(question),
    onSuccess: (reply) => {
      setQuota(reply.quota);
      setLog((l) => [...l, { id: id(), role: "assistant", reply }]);
      track("assistant_answer", { mode: reply.mode });
    },
    onError: (e) => setLog((l) => [...l, { id: id(), role: "problem", text: failureText(e) }]),
  });

  function submit(question: string) {
    const clean = question.trim().slice(0, chars);
    if (!clean || ask.isPending) return;
    setLog((l) => [...l, { id: id(), role: "you", text: clean }]);
    setText("");
    ask.mutate(clean);
    track("assistant_question", {});
  }

  const left = chars - [...text].length;
  const starters = signedIn ? STARTERS.signedIn : STARTERS.visitor;
  const over = q !== null && q.used >= q.limit;

  return (
    <section className="page assistant" aria-labelledby="as-h">
      <header className="page-head">
        <h2 id="as-h">Ask</h2>
        <p>Ask about your own calls, a past vault or how the game works. It explains what happened. It can't tell what will happen.</p>
        <p className="fine as-tag">
          <span className="label">Experimental</span> Explains data, can't predict.
        </p>
      </header>

      {!base() && <p className="note">The assistant needs the Safecrack server, which this build doesn't use.</p>}
      {status.isError && base() && (
        <p className="note bad" role="alert">
          Couldn't reach the assistant.{" "}
          <button type="button" className="btn-link" onClick={() => void status.refetch()}>
            Try again
          </button>
        </p>
      )}
      {resting && (
        <p className="note signal">
          <b>Resting.</b> The assistant is resting until 00:00 UTC. The rules answers keep working.
        </p>
      )}
      {status.data && !signedIn && (
        <p className="note">
          <Link to="/you">Sign in on the You tab</Link> to ask about your own calls. The rules answers work without signing in.
        </p>
      )}

      <div className="as-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
        {log.length === 0 && !ask.isPending && (
          <div className="as-empty">
            <h3 className="sub-head">Try asking</h3>
            <ul className="as-starters">
              {starters.map((s) => (
                <li key={s}>
                  <button type="button" className="as-chip as-start" onClick={() => submit(s)} disabled={ask.isPending}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {log.map((m) =>
          m.role === "you" ? (
            <div key={m.id} className="as-msg as-you">
              <span className="label">You</span>
              <p>{m.text}</p>
            </div>
          ) : m.role === "assistant" ? (
            <div key={m.id} className="as-msg">
              <span className="label">Assistant</span>
              <Reply reply={m.reply} />
            </div>
          ) : (
            <div key={m.id} className="as-msg">
              <p className="note bad" role="alert">
                {m.text}
              </p>
            </div>
          ),
        )}
        {ask.isPending && (
          <div className="as-msg">
            <span className="label">Assistant</span>
            <Thinking />
          </div>
        )}
        <div ref={end} />
      </div>

      <form
        className="as-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <label htmlFor={field} className="as-sr">
          Your question
        </label>
        <textarea
          id={field}
          rows={2}
          value={text}
          maxLength={chars}
          placeholder="Ask about your calls, a vault or the rules"
          disabled={!base()}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        <div className="as-form-row">
          <span className={`fine num ${left < 20 ? "as-low" : ""}`}>{left}</span>
          <button type="submit" className="btn btn-primary" disabled={!base() || ask.isPending || !text.trim()}>
            Ask
          </button>
        </div>
      </form>

      {q && (
        <p className={`fine as-quota ${over ? "as-low" : ""}`}>
          {over
            ? `You've used all ${q.limit} questions today. They reset at 00:00 UTC. The rules answers still work.`
            : `${q.limit - q.used} of ${q.limit} questions left today.`}
        </p>
      )}
      {log.length > 0 && (
        <p>
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setLog([]);
              ask.reset();
            }}
          >
            Clear this conversation
          </button>
        </p>
      )}
    </section>
  );
}
