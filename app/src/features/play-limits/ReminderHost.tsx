import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button, Sheet } from "../../components/ui";
import { useSecurityConfig } from "../legal/security";
import { useLimits } from "./api";

const TICK_MS = 15_000;

/**
 * Counts the time the app is open and visible. After the minutes the player chose, it asks once
 * whether they want a break, then starts counting again. Nothing here nags: one quiet dialog.
 */
export function useSessionClock(minutes: number | null, tickMs = TICK_MS) {
  const [due, setDue] = useState(false);
  const active = useRef(0);
  useEffect(() => {
    if (!minutes) return;
    active.current = 0;
    const id = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      active.current += tickMs;
      if (active.current >= minutes * 60_000) {
        active.current = 0;
        setDue(true);
      }
    }, tickMs);
    return () => clearInterval(id);
  }, [minutes, tickMs]);
  return { due, clear: () => setDue(false) };
}

export function ReminderHost() {
  const on = useSecurityConfig().data?.playLimits === true;
  const minutes = useLimits(on).data?.limits.reminderMinutes ?? null;
  const { due, clear } = useSessionClock(on ? minutes : null);
  const navigate = useNavigate();
  return (
    <Sheet
      open={due}
      onClose={clear}
      size="sm"
      title={`You've been playing for ${minutes} minutes`}
      description="This is the reminder you asked for."
      footer={
        <>
          <Button variant="quiet" onClick={clear}>
            Keep playing
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              clear();
              navigate("/you");
            }}
          >
            Take a break
          </Button>
        </>
      }
    >
      <p>A short walk or a glass of water is always a good move. Your tickets and play-USDC stay where they are.</p>
    </Sheet>
  );
}
