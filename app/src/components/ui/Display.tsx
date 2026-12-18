import { Link } from "react-router";
import { type ReactNode, useState } from "react";
import { Icon, type IconName } from "../Icon";
import { Button } from "./Button";
import { cx, vars } from "./cx";

/** A small label for a status or a count. Colour only where it means something: hit, signal (live), danger. */
export function Badge({
  tone = "neutral",
  dot,
  className,
  children,
}: {
  tone?: "neutral" | "ink" | "outline" | "hit" | "signal" | "danger";
  dot?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cx("ui-badge", className)} data-tone={tone === "neutral" ? undefined : tone}>
      {dot && <span className="ui-badge-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

const initials = (name: string) =>
  name
    .replace(/^@/, "")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("") || "?";

/** A player or community picture: the image if there is one, else initials on a neutral disc. */
export function Avatar({
  name,
  src,
  size,
  decorative,
}: {
  name: string;
  src?: string | null;
  size?: "sm" | "md" | "lg";
  decorative?: boolean;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <span
      className="ui-avatar"
      data-size={size === "md" ? undefined : size}
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": name })}
    >
      {src && !broken ? <img src={src} alt="" onError={() => setBroken(true)} /> : initials(name)}
    </span>
  );
}

/** One number with its label. Put a few in StatGrid. */
export function Stat({ label, value, hint, tone }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: "hit" | "signal" }) {
  return (
    <div className="ui-stat" data-tone={tone}>
      <span className="label">{label}</span>
      <span className="ui-stat-value num">{value}</span>
      {hint && <span className="ui-stat-hint">{hint}</span>}
    </div>
  );
}
export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="ui-stats">{children}</div>;
}

/** A list of rows with dividers. Rows are ListRow. */
export function List({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ul className="ui-list" aria-label={label}>
      {children}
    </ul>
  );
}

/**
 * One row: something on the left (avatar, pins, rank), a title with a line under it, something on the right
 * (a number, a badge, a chevron). With `to` or `onClick` the whole row is the target.
 */
export function ListRow({
  leading,
  title,
  meta,
  trailing,
  to,
  onClick,
  current,
}: {
  leading?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  to?: string;
  onClick?: () => void;
  current?: boolean;
}) {
  const body = (
    <>
      {leading}
      <span className="ui-listrow-main">
        <span className="ui-listrow-title">{title}</span>
        {meta && <span className="ui-listrow-meta">{meta}</span>}
      </span>
      {(trailing || to) && (
        <span className="ui-listrow-end">
          {trailing}
          {to && <Icon name="Next" size={16} />}
        </span>
      )}
    </>
  );
  return (
    <li className="ui-listrow">
      {to ? (
        <Link to={to} className="ui-listrow-in" aria-current={current ? "true" : undefined}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" className="ui-listrow-in" onClick={onClick} aria-current={current ? "true" : undefined}>
          {body}
        </button>
      ) : (
        <div className="ui-listrow-in">{body}</div>
      )}
    </li>
  );
}

/**
 * Nothing here yet, or something went wrong. Say what is missing and the one next step.
 * tone="error" is for a failed load: it announces itself and should offer `action` (Try again).
 */
export function EmptyState({
  icon,
  art,
  title,
  tone = "empty",
  compact,
  level = 3,
  action,
  children,
}: {
  icon?: IconName;
  /** Brand artwork instead of the icon (the vault door). */
  art?: ReactNode;
  title: ReactNode;
  tone?: "empty" | "error";
  compact?: boolean;
  /** Heading level of the title. 3 sits under a Section; use 2 when the state is the whole screen. */
  level?: 2 | 3;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className="ui-empty"
      data-tone={tone === "empty" ? undefined : tone}
      data-compact={compact ? "" : undefined}
      role={tone === "error" ? "alert" : undefined}
    >
      {art}
      {!art && (icon || tone === "error") && (
        <span className="ui-empty-icon">
          <Icon name={icon ?? "Alert"} />
        </span>
      )}
      {level === 2 ? <h2>{title}</h2> : <h3>{title}</h3>}
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** A failed load: what happened in plain words, and a Try again button. Never show raw error text. */
export function ErrorState({
  title = "Couldn't load this",
  level,
  onRetry,
  retryLabel = "Try again",
  art,
  children = "Check your connection and try again. Your tickets and wallet are safe.",
}: {
  title?: ReactNode;
  level?: 2 | 3;
  onRetry?: () => void;
  retryLabel?: string;
  /** Brand artwork in place of the alert icon (the vault door). */
  art?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <EmptyState tone="error" art={art} title={title} level={level} action={onRetry && <Button onClick={onRetry}>{retryLabel}</Button>}>
      {children}
    </EmptyState>
  );
}

/** A grey placeholder the size of what is loading. Keep the real layout's height so nothing jumps. */
export function Skeleton({
  w,
  h = 16,
  block,
  className,
}: {
  w?: number | string;
  h?: number | string;
  block?: boolean;
  className?: string;
}) {
  const px = (v: number | string) => (typeof v === "number" ? `${v}px` : v);
  return (
    <span
      className={cx("ui-skel", className)}
      data-block={block ? "" : undefined}
      style={vars({ "--w": w === undefined ? undefined : px(w), "--h": px(h) })}
      aria-hidden="true"
    />
  );
}

/** Wraps skeletons so a screen reader hears "Loading" once. */
export function SkeletonGroup({ label = "Loading", children }: { label?: string; children: ReactNode }) {
  return (
    <div className="ui-skel-group" role="status" aria-label={label}>
      {children}
    </div>
  );
}

/** A paragraph's worth of lines, the last one shorter. */
export function SkeletonText({ lines = 3 }: { lines?: number }) {
  return (
    <>
      {Array.from({ length: lines }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholder lines
        <Skeleton key={i} w={i === lines - 1 ? "60%" : "100%"} />
      ))}
    </>
  );
}
