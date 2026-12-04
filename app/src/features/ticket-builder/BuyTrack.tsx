import type { BuyStep } from "../../lib/chain";

const STEPS = [
  ["preparing", "Preparing your ticket"],
  ["sending", "Sending to Solana"],
] as const;

export function BuyTrack({ step, wallet }: { step: BuyStep; wallet?: string }) {
  // Signing with the burner happens on this device and is instant, so it is part of preparing.
  // A connected wallet asks the player, so that step gets its own words.
  const at = step === "sending" ? 1 : 0;
  const text = step === "signing" && wallet ? `Approve the ticket in ${wallet}` : STEPS[at][1];
  return (
    <div className="track" role="status">
      <span className="track-bar" aria-hidden="true">
        {STEPS.map(([k], j) => (
          <i key={k} className={j < at ? "done" : j === at ? "now" : ""} />
        ))}
      </span>
      <span>{text}…</span>
    </div>
  );
}
