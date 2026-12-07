// A strip at the top of the app when Safecrack itself has a problem (a stale oracle, a slow
// indexer, a stalled crank). Same data as /status. Quiet when everything works, when the checks
// are unknown, and when the status call itself fails: a banner must never be the thing that alarms.
import { LinkButton, Notice } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { useStatus } from "./StatusPage";

export function DegradedBanner() {
  const on = useFlag("status_page");
  const q = useStatus(on);
  const s = q.data;
  if (!on || !s || s.stale || (s.status !== "degraded" && s.status !== "down")) return null;
  const first = s.components.find((c) => c.status === s.status) ?? s.components.find((c) => c.status !== "ok");
  const detail = (first?.detail ?? "Some parts are affected").replace(/\.$/, "");
  return (
    <div className="status-banner">
      <Notice
        tone={s.status === "down" ? "danger" : "signal"}
        title={s.status === "down" ? "Something is broken." : "Safecrack is running slow."}
        action={
          <LinkButton to="/status" variant="ghost" size="sm">
            Details
          </LinkButton>
        }
      >
        {detail}. Your tickets and wallet are safe.
      </Notice>
    </div>
  );
}
