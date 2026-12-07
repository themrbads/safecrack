// The partner brand as a theme layer: an accent colour (and the text colour that reads on it)
// handed down as CSS variables, plus the logo. The shared parts are not forked or restyled; the
// feature stylesheet only uses the variables for its own visuals (the banner rule, chart bars).
import { resolveAccent } from "@safecrack/shared/partners";
import type { CSSProperties, ReactNode } from "react";
import { Avatar } from "../../components/ui";
import { logoSrc } from "./api";

/** Wraps a screen so `--pt-accent` and `--pt-on-accent` are the partner's (or the safe fallback). */
export function BrandFrame({ accent, children }: { accent: string | null | undefined; children: ReactNode }) {
  const a = resolveAccent(accent);
  const style = { "--pt-accent": a.accent, "--pt-on-accent": a.onAccent } as CSSProperties;
  return (
    <div className="pt-frame" style={style} data-fallback={a.fellBack ? "" : undefined}>
      {children}
    </div>
  );
}

/** The partner's logo (served by our own Worker, never hot-linked), or initials without one. */
export function PartnerMark({
  slug,
  name,
  hasLogo,
  size = "lg",
}: {
  slug: string;
  name: string;
  hasLogo: boolean;
  size?: "sm" | "md" | "lg";
}) {
  return <Avatar name={name} size={size} src={hasLogo ? logoSrc(slug) : null} />;
}
