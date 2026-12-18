import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "./Button";
import { cx } from "./cx";

/**
 * Code or a command with a Copy button. The page never runs what it shows; it is text for a terminal
 * or an editor. `label` names it for sighted and screen reader users ("Terminal", "Node 20").
 */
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
    <div className="ui-codewrap">
      <span className="ui-code-label">{label}</span>
      <div className="ui-code">
        <pre>
          <code>{code}</code>
        </pre>
        <Button className="ui-code-copy" size="sm" variant="secondary" onClick={copy} aria-label={`Copy ${label}`}>
          {state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

/**
 * A small reference table: a few columns of short text. The first cell of each row is its header.
 * It scrolls inside its own box when the screen is narrower than the columns. For a list of things
 * a person acts on, use `List` and `ListRow` instead.
 */
export function Table({
  label,
  head,
  rows,
  className,
}: {
  /** Names the table for screen readers. */
  label: string;
  head: string[];
  rows: ReactNode[][];
  className?: string;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard
    <section className={cx("ui-tablewrap", className)} aria-label={label} tabIndex={0}>
      <table className="ui-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static reference rows
            <tr key={i}>
              {cells.map((c, j) =>
                j === 0 ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static reference cells
                  <th key={j} scope="row">
                    {c}
                  </th>
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static reference cells
                  <td key={j}>{c}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
