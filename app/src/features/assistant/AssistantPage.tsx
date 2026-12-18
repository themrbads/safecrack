// /assistant: ask about your own calls, a past vault or the rules. It calls the stats code as
// tools and cites what came back; it explains, it never predicts. Behind the `ai_assistant` flag
// (the Worker also needs FEATURE_AI=on). Words: vault, pot, call, ticket.
// Built from components/ui; assistant.css only places things (prefix as-).

import { AI_LIMITS } from "@safecrack/shared/ai";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Skeleton,
  SkeletonGroup,
  SkeletonText,
  Stack,
  Textarea,
} from "../../components/ui";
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
            <LinkButton size="sm" to={c.to}>
              {c.label}
            </LinkButton>
          ) : (
            <Badge>{c.label}</Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

function Reply({ reply }: { reply: AskReply }) {
  const soft = reply.mode === "resting" || reply.mode === "over_cap";
  return (
    <Card tone={soft ? "sunken" : "flat"}>
      <Stack gap={3}>
        <p className="as-text">{reply.answer}</p>
        {reply.caveat && <p className="as-fine">{reply.caveat}</p>}
        <Sources reply={reply} />
        {!soft && reply.mode !== "refusal" && (
          <p className="as-fine">
            {KIND_NOTE[reply.mode] ? `${KIND_NOTE[reply.mode]} · ` : ""}As of {when(reply.asOf)}
          </p>
        )}
      </Stack>
    </Card>
  );
}

function Thinking() {
  return (
    <Card>
      <SkeletonGroup label="The assistant is looking at your data">
        <SkeletonText lines={3} />
      </SkeletonGroup>
    </Card>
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
  const end = useRef<HTMLDivElement>(null);
  const status = useQuery({ queryKey: ["assistant", "status"], queryFn: assistantApi.status, enabled: !!base(), staleTime: 30_000 });
  const [quota, setQuota] = useState<{ used: number; limit: number } | null>(null);
  const q = quota ?? status.data?.quota ?? null;
  const signedIn = status.data?.signedIn ?? false;
  const chars = status.data?.questionChars ?? AI_LIMITS.questionChars;
  const resting = status.data?.resting ?? false;

  useEffect(() => saveLog(log), [log]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a message is added
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [log.length]);

  const ask = useMutation({
    mutationFn: (question: string) => assistantApi.ask(question, !signedIn),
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
  const offline = !base();

  return (
    <Page width="wide" className="assistant">
      <PageHeader
        title="Ask"
        badge={<Badge tone="outline">Experimental</Badge>}
        description="Ask about your own calls, a past vault or how the game works. Explains data, can't predict."
      />

      <div className="as-layout">
        <Stack gap={4} className="as-main">
          {offline && <Notice>The assistant needs the Safecrack server, which this build doesn't use.</Notice>}
          {status.isError && !offline && <ErrorState title="Couldn't reach the assistant" onRetry={() => void status.refetch()} />}
          {resting && (
            <Notice tone="signal" title="Resting.">
              The assistant is resting until 00:00 UTC. The rules answers keep working.
            </Notice>
          )}
          {status.data && !signedIn && (
            <Notice
              action={
                <LinkButton size="sm" to="/you">
                  Sign in
                </LinkButton>
              }
            >
              Sign in to ask about your own calls. The rules answers work without signing in.
            </Notice>
          )}

          <Section title="Conversation" level={2}>
            <div className="as-log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
              {log.length === 0 && !ask.isPending && status.isLoading && (
                <SkeletonGroup label="Loading">
                  <Skeleton h={44} block />
                  <Skeleton h={44} block />
                </SkeletonGroup>
              )}
              {log.length === 0 && !ask.isPending && !status.isLoading && (
                <EmptyState
                  title="Try asking"
                  action={
                    <ul className="as-starters" aria-label="Starter questions">
                      {starters.map((s) => (
                        <li key={s}>
                          <Button wide className="as-start" onClick={() => submit(s)} disabled={ask.isPending}>
                            {s}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  }
                >
                  Pick a question, or write your own below.
                </EmptyState>
              )}
              {log.map((m) =>
                m.role === "you" ? (
                  <div key={m.id} className="as-msg as-you">
                    <span className="label">You</span>
                    <Card tone="sunken">
                      <p className="as-text">{m.text}</p>
                    </Card>
                  </div>
                ) : m.role === "assistant" ? (
                  <div key={m.id} className="as-msg">
                    <span className="label">Assistant</span>
                    <Reply reply={m.reply} />
                  </div>
                ) : (
                  <div key={m.id} className="as-msg">
                    <Notice tone="danger">{m.text}</Notice>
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
          </Section>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(text);
            }}
          >
            <Stack gap={3}>
              <Field label="Your question" hint={`${left} characters left`}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    value={text}
                    maxLength={chars}
                    placeholder="Ask about your calls, a vault or the rules"
                    disabled={offline}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        submit(text);
                      }
                    }}
                  />
                )}
              </Field>
              <Row split>
                {log.length > 0 ? (
                  <Button
                    variant="quiet"
                    onClick={() => {
                      setLog([]);
                      ask.reset();
                    }}
                  >
                    Clear this conversation
                  </Button>
                ) : (
                  <span />
                )}
                <Button type="submit" variant="primary" loading={ask.isPending} disabled={offline || !text.trim()}>
                  Ask
                </Button>
              </Row>
            </Stack>
          </form>
        </Stack>

        <Stack gap={4} as="aside" className="as-aside">
          <Card title="Today">
            {status.isLoading && !q ? (
              <Skeleton w="70%" />
            ) : q ? (
              <p className="as-quota" data-over={over ? "" : undefined}>
                {over
                  ? `You've used all ${q.limit} questions today. They reset at 00:00 UTC. The rules answers still work.`
                  : `${q.limit - q.used} of ${q.limit} questions left today.`}
              </p>
            ) : (
              <p className="as-fine">Your allowance shows here once the assistant answers.</p>
            )}
          </Card>
          <Card title="What it does">
            <Stack gap={2}>
              <p className="as-fine">It reads your stats and past vaults, then cites where each number came from.</p>
              <p className="as-fine">It never predicts a result or promises a pot. Your conversation stays in this tab.</p>
            </Stack>
          </Card>
        </Stack>
      </div>
    </Page>
  );
}
