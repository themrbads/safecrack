import { useId, type ComponentPropsWithRef, type ReactNode } from "react";
import { Icon } from "../Icon";
import { cx } from "./cx";

export interface FieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  "aria-required"?: true;
}

/**
 * A label, the control, a hint and an error, wired together for screen readers.
 * The control is a function so the ids land on it: <Field label="Name">{(p) => <Input {...p} />}</Field>
 */
export function Field({
  label,
  hint,
  error,
  required,
  optional,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  /** Say what went wrong and how to fix it. Setting it marks the control invalid. */
  error?: ReactNode;
  required?: boolean;
  optional?: boolean;
  className?: string;
  children: (props: FieldControlProps) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy = [hint && hintId, error && errId].filter(Boolean).join(" ");
  return (
    <div className={cx("ui-field", className)}>
      <label className="ui-field-label" htmlFor={id}>
        {label}
        {optional && <span className="ui-field-opt"> (optional)</span>}
      </label>
      {children({
        id,
        ...(describedBy && { "aria-describedby": describedBy }),
        ...(error && { "aria-invalid": true as const }),
        ...(required && { "aria-required": true as const }),
      })}
      {hint && (
        <p className="ui-field-hint" id={hintId}>
          {hint}
        </p>
      )}
      {error && (
        <p className="ui-field-error" id={errId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({ className, ...rest }: ComponentPropsWithRef<"input">) {
  return <input className={cx("ui-input", className)} {...rest} />;
}

export function Textarea({ className, rows = 4, ...rest }: ComponentPropsWithRef<"textarea">) {
  return <textarea className={cx("ui-input", className)} rows={rows} {...rest} />;
}

/** A native select (best on phones), restyled. For two or three choices prefer Tabs; for on/off use Switch. */
export function Select({ className, children, ...rest }: ComponentPropsWithRef<"select">) {
  return (
    <div className="ui-selectwrap">
      <select className={cx("ui-input", className)} {...rest}>
        {children}
      </select>
      <Icon name="Chevron" size={16} />
    </div>
  );
}

export function Checkbox({ label, className, ...rest }: Omit<ComponentPropsWithRef<"input">, "type"> & { label: ReactNode }) {
  return (
    <label className={cx("ui-check", className)}>
      <input type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

/** An on/off setting that applies at once. Use a Checkbox for something saved with a form. */
export function Switch({
  label,
  checked,
  onChange,
  disabled,
  className,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cx("ui-switchrow", className)}>
      <span id={id}>{label}</span>
      <button
        type="button"
        role="switch"
        className="ui-switch"
        aria-checked={checked}
        aria-labelledby={id}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}
