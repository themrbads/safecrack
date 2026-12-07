// The slot where Cloudflare Turnstile draws for the faucet (lib/turnstile.ts). Quiet while the
// check runs by itself; when Cloudflare needs a tap, the widget shows here with a line saying why.
// Nothing renders when this build has no human check.

import { Notice } from "./ui";
import { useFlag } from "../lib/flags";
import { setHumanSlot, useHumanCheck } from "../lib/turnstile";
import "./human-check.css";

export function HumanCheck() {
  const flag = useFlag("turnstile");
  const phase = useHumanCheck((s) => s.phase);
  if (!flag || !import.meta.env.VITE_TURNSTILE_SITE_KEY) return null;
  return (
    <div className="hc" data-phase={phase}>
      {phase === "checking" && <Notice>Checking you're human, one moment…</Notice>}
      {phase === "needs-you" && <Notice tone="signal">One quick check to confirm you're human, then your wallet is funded.</Notice>}
      <div className="hc-slot" ref={setHumanSlot} />
    </div>
  );
}
