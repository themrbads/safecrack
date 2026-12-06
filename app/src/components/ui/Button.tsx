import type { ComponentPropsWithRef, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { Icon, type IconName } from "../Icon";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
const VARIANT: Record<ButtonVariant, string> = {
  primary: "btn-primary",
  secondary: "btn-ghost",
  quiet: "btn-quiet",
  danger: "btn-danger",
};

interface Look {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  /** Fill the width of its container (phone forms, sheet footers). */
  wide?: boolean;
}
const look = ({ variant = "secondary", size = "md", wide }: Look) =>
  cx("btn", VARIANT[variant], size === "sm" && "btn-small", wide && "btn-wide");

/** The one button. Primary is the single main action on a screen; secondary is the default. */
export function Button({
  variant,
  size,
  wide,
  loading,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ComponentPropsWithRef<"button"> & Look & { loading?: boolean }) {
  return (
    <button
      type={type}
      className={cx(look({ variant, size, wide }), className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <span className="ui-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** A link that looks like a button: `to` for a route in the app, `href` for anywhere else. */
export function LinkButton({
  variant,
  size,
  wide,
  className,
  ...rest
}: ((Omit<LinkProps, "to"> & { to: LinkProps["to"] }) | (ComponentPropsWithRef<"a"> & { to?: undefined })) & Look) {
  const cls = cx(look({ variant, size, wide }), className);
  if (rest.to !== undefined) return <Link {...(rest as LinkProps)} className={cls} />;
  return <a {...(rest as ComponentPropsWithRef<"a">)} className={cls} />;
}

/** A button that is only an icon. `label` is required: it is the accessible name and the tooltip. */
export function IconButton({
  icon,
  label,
  size,
  pressed,
  className,
  children,
  type = "button",
  ...rest
}: Omit<ComponentPropsWithRef<"button">, "aria-label"> & {
  icon: IconName;
  label: string;
  size?: "md" | "sm";
  pressed?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      type={type}
      className={cx("icon-btn ui-iconbtn", className)}
      data-size={size === "sm" ? "sm" : undefined}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      {...rest}
    >
      <Icon name={icon} />
      {children}
    </button>
  );
}
