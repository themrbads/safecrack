import type { KeyboardEvent, ReactNode } from "react";
import { cx } from "./cx";

export interface TabItem {
  id: string;
  label: ReactNode;
  /** A small number after the label (unread, results). */
  count?: number;
  disabled?: boolean;
}

/**
 * Switches between views of the same screen (not between screens: those are routes and use the top bar).
 * Arrow keys, Home and End move between tabs; the tab you land on is selected. Pair with TabPanel.
 */
export function Tabs({
  items,
  value,
  onChange,
  label,
  idBase,
  fill,
  className,
}: {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** What the tabs choose between, read out by screen readers ("Period"). */
  label: string;
  /** Shared with TabPanel so each panel names its tab. */
  idBase: string;
  /** Stretch the tabs across the full width (phone toggles). */
  fill?: boolean;
  className?: string;
}) {
  const enabled = items.filter((i) => !i.disabled);

  const move = (e: KeyboardEvent) => {
    const at = enabled.findIndex((i) => i.id === value);
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? enabled[(at + 1) % enabled.length]
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? enabled[(at - 1 + enabled.length) % enabled.length]
          : e.key === "Home"
            ? enabled[0]
            : e.key === "End"
              ? enabled[enabled.length - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    onChange(next.id);
    document.getElementById(`${idBase}-tab-${next.id}`)?.focus();
  };

  return (
    <div role="tablist" aria-label={label} className={cx("ui-tabs", className)} data-fill={fill ? "" : undefined} onKeyDown={move}>
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`${idBase}-tab-${t.id}`}
          className="ui-tab"
          aria-selected={t.id === value}
          aria-controls={t.id === value ? `${idBase}-panel-${t.id}` : undefined}
          tabIndex={t.id === value ? 0 : -1}
          disabled={t.disabled}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {t.count !== undefined && <span className="ui-tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** The content of one tab. Renders only while its tab is selected. */
export function TabPanel({ idBase, id, value, children }: { idBase: string; id: string; value: string; children: ReactNode }) {
  if (id !== value) return null;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a tab panel without focusable content must be reachable by keyboard
    <div role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-tab-${id}`} tabIndex={0}>
      {children}
    </div>
  );
}
