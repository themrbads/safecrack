/** Join class names, skipping anything falsy. */
export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

/** Inline custom properties (--gap, --min) typed as a style object. */
export const vars = (o: Record<`--${string}`, string | undefined>) => o as import("react").CSSProperties;
