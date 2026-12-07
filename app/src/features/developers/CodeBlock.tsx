import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui";

/** Code with a Copy button. The page never runs what it shows; it is text for a terminal or an editor. */
export function CodeBlock({ code, label }: { code: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };

  return (
    <div className="dev-codewrap">
      <span className="dev-code-label">{label}</span>
      <div className="dev-code">
        <pre>
          <code>{code}</code>
        </pre>
        <Button className="dev-code-copy" size="sm" variant="secondary" onClick={copy} aria-label={`Copy ${label}`}>
          {state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : "Copy"}
        </Button>
      </div>
    </div>
  );
}
