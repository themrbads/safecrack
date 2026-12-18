import { useState } from "react";
import { AGE_GATE_COPY, LEGAL_VERSION } from "../../../../packages/shared/src/security";
import { Button, Checkbox, EmptyState, Page, PageHeader, Sheet, Stack } from "../../components/ui";
import { LegalFooter } from "./LegalFooter";
import { setGateAnswer, useSecurityConfig } from "./security";

const outside = (doc: string) => `${import.meta.env.BASE_URL}play/legal/${doc}`;

/**
 * The 18+ question, shown on a first visit before any wallet is set up. It is a self-declaration:
 * nothing is checked and no document is asked for, and the copy says so.
 */
export function AgeGateDialog() {
  const [sure, setSure] = useState(false);
  const version = useSecurityConfig().data?.legalVersion ?? LEGAL_VERSION;
  return (
    <Sheet
      open
      dismissible={false}
      onClose={() => undefined}
      title="Before you play"
      footer={
        <>
          <Button variant="quiet" onClick={() => setGateAnswer({ kind: "declined" })}>
            No, leave
          </Button>
          <Button variant="primary" disabled={!sure} onClick={() => setGateAnswer({ kind: "ok", version })}>
            Continue
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        <p>{AGE_GATE_COPY.notice}</p>
        <Checkbox label={AGE_GATE_COPY.checkbox} checked={sure} onChange={(e) => setSure(e.target.checked)} />
        <p className="fine">
          Read the{" "}
          <a href={outside("terms")} target="_blank" rel="noopener noreferrer">
            Terms
          </a>
          , the{" "}
          <a href={outside("privacy")} target="_blank" rel="noopener noreferrer">
            Privacy Policy
          </a>{" "}
          and{" "}
          <a href={outside("responsible-play")} target="_blank" rel="noopener noreferrer">
            Responsible play
          </a>
          . {AGE_GATE_COPY.selfDeclaration}
        </p>
      </Stack>
    </Sheet>
  );
}

/** What someone who said no sees instead of the app. */
export function AgeGateExit() {
  return (
    <main className="main lg-exit">
      <Page width="narrow">
        <PageHeader title="Safecrack is for adults" description="Play-USDC has no cash value either way." />
        <EmptyState
          level={2}
          icon="Info"
          title="Come back when you're 18"
          action={
            <Button variant="quiet" onClick={() => setGateAnswer(null)}>
              I tapped by mistake
            </Button>
          }
        >
          You need to be 18 or older to play. This browser only remembers your answer.
        </EmptyState>
        <LegalFooter />
      </Page>
    </main>
  );
}
