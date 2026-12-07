import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./Button";
import { cx } from "./cx";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Sheets open at once, innermost last. Only the innermost answers Escape, and the page scroll lock
// is taken by the first and given back by the last, whatever order they close in.
const stack: symbol[] = [];
let savedOverflow = "";

/**
 * A dialog over the page: centred on a desktop, a sheet rising from the bottom on a phone.
 * Escape, the close button or a tap on the dim closes it. Focus moves in, stays in, and goes back
 * to what opened it. Put the main action in `footer`. Use it for a short task, not a whole screen.
 */
export function Sheet({
  open,
  onClose,
  title,
  description,
  footer,
  size,
  dismissible = true,
  children,
}: {
  open: boolean;
  /** Called by Escape, the close button and a tap on the dim (none of them when `dismissible` is false). */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** false: a question that needs an answer (the age gate). Only the footer buttons close it. */
  dismissible?: boolean;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const dismiss = useRef(dismissible);
  dismiss.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const me = Symbol("sheet");
    if (stack.length === 0) {
      savedOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    stack.push(me);
    // Start on the first field or action inside; fall back to the dialog itself.
    (box.current?.querySelector<HTMLElement>("[data-autofocus], input, textarea, select") ?? box.current)?.focus();
    const keys = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (dismiss.current) close.current();
        return;
      }
      if (e.key !== "Tab" || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keys);
    return () => {
      document.removeEventListener("keydown", keys);
      stack.splice(stack.indexOf(me), 1);
      if (stack.length === 0) document.body.style.overflow = savedOverflow;
      before?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes from the document; tapping the dim is a pointer-only shortcut
    <div
      className="ui-scrim"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissible) onClose();
      }}
    >
      <div
        ref={box}
        className="ui-sheet"
        data-size={size === "md" ? undefined : size}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
      >
        <div className="ui-sheet-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descId}>{description}</p>}
          </div>
          {dismissible && <IconButton icon="Close" label="Close" size="sm" onClick={onClose} />}
        </div>
        {children}
        {footer && <div className="ui-sheet-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
/** Same component, for places that read better as "a modal". */
export const Modal = Sheet;

/**
 * The look of one toast. The app's toast host decides when to show it (ok fades after 5 s;
 * bad stays until dismissed) and puts it in a live region.
 */
export function Toast({ kind = "ok", children, onDismiss }: { kind?: "ok" | "bad"; children: ReactNode; onDismiss?: () => void }) {
  return (
    <div className="ui-toast" data-kind={kind === "bad" ? "bad" : undefined}>
      <span>{children}</span>
      {onDismiss && (
        <button type="button" className="btn-link" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}

/** A message inside the page flow. danger announces itself to screen readers; the others do not interrupt. */
export function Notice({
  tone = "info",
  title,
  action,
  className,
  children,
}: {
  tone?: "info" | "signal" | "danger" | "hit";
  title?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cx("ui-notice", className)}
      data-tone={tone === "info" ? undefined : tone}
      role={tone === "danger" ? "alert" : "status"}
    >
      <span>
        {title && <b>{title} </b>}
        {children}
      </span>
      {action}
    </div>
  );
}
