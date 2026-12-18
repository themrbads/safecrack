import type { ReactNode } from "react";
import { cx } from "./cx";

/**
 * Long-form reading text (legal pages, guidelines): a readable line length, space between
 * paragraphs and lists, and quiet h3 sub-headings. Put it inside a `Section` or a `Card`.
 */
export function Prose({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("ui-prose", className)}>{children}</div>;
}
