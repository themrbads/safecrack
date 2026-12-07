import { useMemo, useState } from "react";
import { cleanAccent, cleanBrand, cleanLogo, cleanRef, type EmbedConfig, embedQuery, embedSnippet } from "@safecrack/shared/embed";
import { Field, Input, Notice, Section, Select, Stack } from "../../components/ui";
import { CodeBlock } from "./CodeBlock";
import { siteOrigin } from "./origin";

interface Draft {
  layout: EmbedConfig["layout"];
  theme: EmbedConfig["theme"];
  lang: EmbedConfig["lang"];
  accent: string;
  brand: string;
  logo: string;
  ref: string;
}
const START: Draft = { layout: "full", theme: "auto", lang: "en", accent: "", brand: "", logo: "", ref: "" };

/** What a typed value turns into, and what to tell the person when it will be ignored. */
export function readDraft(d: Draft): { cfg: Partial<EmbedConfig>; errors: Partial<Record<"accent" | "brand" | "logo" | "ref", string>> } {
  const errors: Partial<Record<"accent" | "brand" | "logo" | "ref", string>> = {};
  const text = (v: string) => v.trim();
  const accent = text(d.accent) ? cleanAccent(text(d.accent)) : null;
  if (text(d.accent) && !accent) errors.accent = "Use six hex digits, like #e0b04a.";
  const brand = text(d.brand) ? cleanBrand(d.brand) : null;
  if (text(d.brand) && !brand) errors.brand = "Up to 24 characters, no < or >.";
  const logo = text(d.logo) ? cleanLogo(text(d.logo)) : null;
  if (text(d.logo) && !logo) errors.logo = "Use a full https address, up to 300 characters.";
  const ref = text(d.ref) ? cleanRef(text(d.ref)) : null;
  if (text(d.ref) && !ref) errors.ref = "3 to 32 letters, numbers, dashes or underscores.";
  return { cfg: { layout: d.layout, theme: d.theme, lang: d.lang, accent, brand, logo, ref }, errors };
}

export function EmbedBuilder() {
  const [d, setD] = useState<Draft>(START);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const origin = siteOrigin();
  const { cfg, errors } = useMemo(() => readDraft(d), [d]);
  const snippet = embedSnippet(origin, cfg);
  const q = embedQuery(cfg);
  const src = `${origin}/embed/vault${q ? `?${q}` : ""}`;

  return (
    <Section
      title="Widget builder"
      description="Pick a look, check it on the right, then copy two lines into your page. The widget needs no key and sets no cookies."
    >
      <div className="dev-builder">
        <Stack gap={4}>
          <Field label="Layout">
            {(p) => (
              <Select {...p} value={d.layout} onChange={(e) => set("layout", e.target.value as Draft["layout"])}>
                <option value="full">Full, with the five calls</option>
                <option value="compact">Compact</option>
              </Select>
            )}
          </Field>
          <Field label="Theme">
            {(p) => (
              <Select {...p} value={d.theme} onChange={(e) => set("theme", e.target.value as Draft["theme"])}>
                <option value="auto">Match the visitor</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </Select>
            )}
          </Field>
          <Field label="Language">
            {(p) => (
              <Select {...p} value={d.lang} onChange={(e) => set("lang", e.target.value as Draft["lang"])}>
                <option value="en">English</option>
                <option value="es">Español</option>
                <option value="fr">Français</option>
                <option value="pt">Português</option>
              </Select>
            )}
          </Field>
          <Field label="Accent colour" optional error={errors.accent} hint="Buttons and bars.">
            {(p) => (
              <Input {...p} value={d.accent} placeholder="#e0b04a" autoComplete="off" onChange={(e) => set("accent", e.target.value)} />
            )}
          </Field>
          <Field label="Your name" optional error={errors.brand} hint="Shown instead of Safecrack in the header.">
            {(p) => (
              <Input {...p} value={d.brand} placeholder="Sol Weekly" autoComplete="off" onChange={(e) => set("brand", e.target.value)} />
            )}
          </Field>
          <Field label="Your logo address" optional error={errors.logo}>
            {(p) => (
              <Input
                {...p}
                value={d.logo}
                inputMode="url"
                placeholder="https://example.com/logo.png"
                autoComplete="off"
                onChange={(e) => set("logo", e.target.value)}
              />
            )}
          </Field>
          <Field label="Referral code" optional error={errors.ref} hint="Players who join from your widget count for this code.">
            {(p) => <Input {...p} value={d.ref} autoComplete="off" onChange={(e) => set("ref", e.target.value)} />}
          </Field>
        </Stack>
        <Stack gap={4}>
          <iframe
            className="dev-preview"
            title="Widget preview"
            src={src}
            sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            style={{ height: cfg.layout === "compact" ? 260 : 440 }}
          />
          {Object.keys(errors).length > 0 && (
            <Notice tone="signal" title="Some settings are ignored.">
              The fields marked above are left out of the snippet until they are valid.
            </Notice>
          )}
          <CodeBlock label="Paste this into your page" code={snippet} />
          <p className="fine">
            The link inside the div is what a visitor sees if scripts are blocked. The widget refreshes every 10 seconds only while it is on
            screen.
          </p>
        </Stack>
      </div>
    </Section>
  );
}
