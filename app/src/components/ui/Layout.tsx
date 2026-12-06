import { useId, type ElementType, type ReactNode } from "react";
import { Link } from "react-router";
import { Icon } from "../Icon";
import { cx, vars } from "./cx";

/** The page column. Every routed screen sits in one. narrow: forms and reading. default: lists. wide: dashboards. */
export function Page({ width, className, children }: { width?: "narrow" | "default" | "wide"; className?: string; children: ReactNode }) {
  return (
    <div className={cx("ui-page", className)} data-width={width === "default" ? undefined : width}>
      {children}
    </div>
  );
}

/** Vertical rhythm: children spaced by a token (1 to 9 from tokens.css, default 4). */
export function Stack({
  gap = 4,
  as: As = "div",
  className,
  children,
}: {
  gap?: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  as?: ElementType;
  className?: string;
  children: ReactNode;
}) {
  return (
    <As className={cx("ui-stack", className)} style={vars({ "--gap": `var(--s-${gap})` })}>
      {children}
    </As>
  );
}

/** Items side by side that wrap on a phone. split: first group left, last group right. */
export function Row({
  gap = 3,
  split,
  align,
  className,
  children,
}: {
  gap?: 1 | 2 | 3 | 4 | 5 | 6;
  split?: boolean;
  align?: "start" | "center" | "end" | "baseline";
  className?: string;
  children: ReactNode;
}) {
  const a = align === "start" ? "flex-start" : align === "end" ? "flex-end" : align;
  return (
    <div className={cx("ui-row", className)} data-split={split ? "" : undefined} style={vars({ "--gap": `var(--s-${gap})`, "--align": a })}>
      {children}
    </div>
  );
}

/** Cards in a responsive grid: as many columns as fit `min` px, one on a phone. */
export function Grid({
  min = 220,
  gap = 4,
  className,
  children,
}: {
  min?: number;
  gap?: 2 | 3 | 4 | 5 | 6;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx("ui-grid", className)} style={vars({ "--min": `${min}px`, "--gap": `var(--s-${gap})` })}>
      {children}
    </div>
  );
}

/** The top of a routed screen: one h1, an optional line under it, actions on the right, an optional back link above. */
export function PageHeader({
  title,
  description,
  actions,
  back,
  badge,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
  badge?: ReactNode;
}) {
  return (
    <header className="ui-pagehead">
      {back && (
        <Link className="ui-back" to={back.to}>
          <Icon name="Back" size={16} />
          {back.label}
        </Link>
      )}
      <div className="ui-pagehead-top">
        <div className="ui-pagehead-text">
          <h1>
            {title} {badge}
          </h1>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="ui-row">{actions}</div>}
      </div>
    </header>
  );
}

/** A titled block of a screen. level 2 for a screen's main sections, 3 inside another section. */
export function Section({
  title,
  description,
  actions,
  level = 2,
  className,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  level?: 2 | 3;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const H = level === 2 ? "h2" : "h3";
  return (
    <section className={cx("ui-section", className)} aria-labelledby={id}>
      <div className="ui-section-head">
        <div>
          <H id={id}>{title}</H>
          {description && <p>{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A surface that groups related content. Pass `to` or `onClick` and the whole card is the target. */
export function Card({
  tone,
  pad,
  title,
  actions,
  titleLevel = 3,
  to,
  onClick,
  className,
  children,
}: {
  /** flat (default): a line. raised: the one floating surface of a screen. sunken: a quiet well inside a card. */
  tone?: "flat" | "raised" | "sunken";
  pad?: "md" | "lg" | "none";
  title?: ReactNode;
  actions?: ReactNode;
  titleLevel?: 2 | 3;
  to?: string;
  onClick?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const H = titleLevel === 2 ? "h2" : "h3";
  const inner = (
    <>
      {(title || actions) && (
        <div className="ui-card-head">
          {title && <H>{title}</H>}
          {actions}
        </div>
      )}
      {children}
    </>
  );
  const props = {
    className: cx("ui-card", className),
    "data-tone": tone === "flat" ? undefined : tone,
    "data-pad": pad === "md" ? undefined : pad,
  };
  if (to)
    return (
      <Link to={to} {...props}>
        {inner}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} {...props}>
        {inner}
      </button>
    );
  return <div {...props}>{inner}</div>;
}
