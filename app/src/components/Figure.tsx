import { useEffect, useRef } from "react";
import { renderRoll } from "../lib/roll";

/** A money figure: snaps to the new value, read the same by screen readers. */
export function Figure({ value, className }: { value: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (ref.current) renderRoll(ref.current, value);
  }, [value]);
  return <span ref={ref} className={`num ${className}`} role="img" />;
}
