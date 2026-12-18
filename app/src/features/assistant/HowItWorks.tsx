// /assistant/how-it-works (workstream: analytics-data, roadmap 7.5): one recorded question,
// start to finish, and the ideas behind it in plain words. Behind the `how_it_works` flag.
// The trace is a fixture (trace.ts): no real player, prompt or answer is shown.

import { useState } from "react";
import { Badge, Card, Grid, Meter, Notice, Page, PageHeader, Section, Stack, Switch } from "../../components/ui";
import { TRACE, isGrounded } from "./trace";
import "./how-it-works.css";

const PIPELINE = [
  { name: "Question", what: "Your words, sorted into a type. The text itself is not kept." },
  { name: "Tools", what: "Our own stats code is asked for the facts. The model never guesses a number." },
  { name: "Validator", what: "Every number in the answer must be one a tool returned." },
  { name: "Cache", what: "The same question about the same vault is answered from memory, for free." },
  { name: "Budget", what: "Each day has a limit of neurons. When it is spent, a plain template answers." },
];

const IDEAS = [
  {
    t: "Language models",
    d: "A model reads tokens (small pieces of words) and writes the likely next ones. Running it is called inference. It costs neurons here.",
  },
  {
    t: "Prompts and structured outputs",
    d: "The prompt sets the rules. Asking for a fixed shape (named fields) lets code check the reply instead of trusting prose.",
  },
  {
    t: "Tool calling",
    d: "The model asks us to run a function, we run it, and it writes from the result. The facts come from our code, not its memory.",
  },
  {
    t: "Embeddings, vectors and RAG",
    d: "Text becomes numbers so similar meanings sit close together. Search finds the closest pieces and puts them in the prompt.",
  },
  {
    t: "Evaluation",
    d: "A fixed set of questions with known good answers, run again after every change. A drop means the change made things worse.",
  },
  { t: "Stopping made-up answers", d: "Use tools, check numbers, allow 'I can't tell', and fall back to a template when a check fails." },
  {
    t: "Security and privacy",
    d: "Text from people can try to give the model orders. We send only what is needed, never hidden wallets, and keep no prompts.",
  },
];

/** Code that may be wider than the screen: it scrolls inside its own box, which the keyboard can reach. */
function Code({ label, children }: { label: string; children: string }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard
    <section className="hw-code-wrap" aria-label={label} tabIndex={0}>
      <pre className="hw-code">{children}</pre>
    </section>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <Card title={`${n}. ${title}`}>
      <Stack gap={3}>{children}</Stack>
    </Card>
  );
}

export function HowItWorks() {
  const [broken, setBroken] = useState(false);
  const shown = broken ? TRACE.badAnswer : TRACE.answer;
  const ok = isGrounded(shown, TRACE.toolResult);
  return (
    <Page width="wide">
      <PageHeader
        title="How the assistant works"
        description="One question, followed from your words to the answer. This is a recorded example with a made-up player."
        badge={<Badge tone="outline">Example trace</Badge>}
      />

      <Section title="The pipeline">
        <ol className="hw-flow" aria-label="Pipeline, in order">
          {PIPELINE.map((s) => (
            <li key={s.name} className="hw-flow-step">
              <strong>{s.name}</strong>
              <span>{s.what}</span>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="One question, step by step">
        <Grid min={420}>
          <Step n={1} title="You ask">
            <p className="hw-quote">{TRACE.question}</p>
            <p className="fine">Counted as a "{TRACE.bucket}" question. Only that label is kept for statistics, never the words.</p>
          </Step>
          <Step n={2} title="The prompt">
            <ul className="hw-lines">
              {TRACE.system.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </Step>
          <Step n={3} title="The model asks for a tool">
            <Code label="Tool call">{`${TRACE.toolCall.name}(${JSON.stringify(TRACE.toolCall.args)})`}</Code>
          </Step>
          <Step n={4} title="The tool answers">
            <Code label="Tool result">{JSON.stringify(TRACE.toolResult, null, 2)}</Code>
          </Step>
        </Grid>
      </Section>

      <Section title="The answer and the check">
        <Card>
          <Stack gap={4}>
            <Switch checked={broken} onChange={setBroken} label="Pretend the model got a number wrong" />
            <p className="hw-quote" data-state={ok ? "ok" : "bad"}>
              {shown}
            </p>
            {ok ? (
              <Notice tone="hit" title="Every number matches">
                3 of 5 and 40.00 both came back from the tool, so the answer is sent as written.
              </Notice>
            ) : (
              <Stack gap={3}>
                <Notice tone="danger" title="The validator caught a number that no tool returned">
                  "4 of 5" is not in the tool result, which says 3. The model's answer is thrown away.
                </Notice>
                <p className="label">Sent instead, from a template</p>
                <p className="hw-quote">{TRACE.fallback}</p>
              </Stack>
            )}
          </Stack>
        </Card>
      </Section>

      <Section title="What it cost">
        <Card>
          <Meter
            label="Neurons for this answer"
            value={TRACE.neurons}
            max={TRACE.dailyCap}
            text={`${TRACE.neurons} of ${TRACE.dailyCap.toLocaleString("en-US")} a day`}
          />
          <p className="fine">
            The free plan gives a fixed number of neurons a day. A cached answer costs none, and the fallback costs none.
          </p>
        </Card>
      </Section>

      <Section title="The ideas, in plain words">
        <Grid min={280}>
          {IDEAS.map((i) => (
            <Card key={i.t} title={i.t}>
              <p>{i.d}</p>
            </Card>
          ))}
        </Grid>
      </Section>
    </Page>
  );
}
