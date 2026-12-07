// /mod/try: a sample post with the Report and Block buttons and the guidelines gate, so the
// whole report-to-appeal path can be tried (and tested) before discussions and chat mount these
// components on real posts. Behind the `moderation_tools` flag; delete once those ship.
import { useState } from "react";
import { useFlag } from "../../lib/flags";
import { BlockButton } from "./BlockButton";
import { ReportButton } from "./ReportButton";
import { useGuidelinesGate } from "./useGuidelinesGate";
import "./safety.css";

export function ReportDemo() {
  const on = useFlag("moderation_tools");
  const { ensure, dialog } = useGuidelinesGate();
  const [sent, setSent] = useState(false);
  if (!on) return null;
  return (
    <section className="page" aria-labelledby="rd-h">
      <header className="page-head">
        <h2 id="rd-h">Try reporting</h2>
        <p>A sample post. Nothing here is a real person.</p>
      </header>
      <article className="mod-card">
        <p>Free SOL for the first 100 wallets, send yours to sol-drop.xyz</p>
        <div className="mod-actions">
          <ReportButton targetKind="post" targetId="demo-post-1" />
          <BlockButton target="DemoWa11et1111111111111111111111111111111111" />
        </div>
      </article>
      <p>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={async () => {
            if (await ensure()) setSent(true);
          }}
        >
          Post something
        </button>
      </p>
      {sent && <p role="status">Posted (not really).</p>}
      {dialog}
    </section>
  );
}
