// /partners/apply: ecosystem projects ask to become a partner. Nothing is public until an admin
// approves. The Worker repeats every rule here (slug, text check, Turnstile, limits).
import {
  accentProblem,
  normalizePartnerSlug,
  PARTNER_KIND_LABELS,
  PARTNER_KINDS,
  PARTNER_LIMITS,
  PARTNER_SLUG_PROBLEMS,
  type PartnerKind,
  partnerSlugProblem,
  safeHttpsUrl,
} from "@safecrack/shared/partners";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { Button, Field, Input, LinkButton, Notice, Page, PageHeader, Select, Stack, Textarea } from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { apply, PartnerError, type TeamPartner } from "./api";
import { Message, NotAvailable } from "./states";
import { Turnstile, turnstileOn } from "./Turnstile";
import "./partners.css";

const autoSlug = (name: string) =>
  normalizePartnerSlug(name.replace(/[^a-zA-Z0-9]+/g, "-"))
    .replace(/^-+|-+$/g, "")
    .slice(0, PARTNER_LIMITS.slugMax);

export function ApplyRoute() {
  return useFlag("partners") ? <ApplyPage /> : <NotAvailable />;
}

export function ApplyPage() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [kind, setKind] = useState<PartnerKind>("defi");
  const [tagline, setTagline] = useState("");
  const [description, setDescription] = useState("");
  const [accent, setAccent] = useState("");
  const [links, setLinks] = useState("");
  const [note, setNote] = useState("");
  const [token, setToken] = useState("");
  const [sent, setSent] = useState<TeamPartner | null>(null);
  const onToken = useCallback((t: string) => setToken(t), []);

  const useSlug = slugTouched ? slug : autoSlug(name);
  const slugP = useSlug ? partnerSlugProblem(useSlug) : null;
  const accentP = accent ? accentProblem(accent.trim()) : null;
  const linkList = links
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const badLink = linkList.find((l) => !safeHttpsUrl(l));
  const tooManyLinks = linkList.length > PARTNER_LIMITS.linksMax;
  const ready =
    name.trim().length >= PARTNER_LIMITS.nameMin &&
    !!useSlug &&
    !slugP &&
    !accentP &&
    !badLink &&
    !tooManyLinks &&
    (!turnstileOn() || !!token);

  const send = useMutation({
    mutationFn: () =>
      apply({
        name: name.trim(),
        slug: useSlug,
        kind,
        brand: { tagline, description, ...(accent ? { accent: accent.trim() } : {}), links: linkList },
        note,
        ...(token ? { turnstileToken: token } : {}),
      }),
    onSuccess: (r) => {
      setSent(r.partner);
      void qc.invalidateQueries({ queryKey: ["partners", "mine"] });
    },
  });
  const err = send.error instanceof PartnerError ? send.error : null;

  if (sent)
    return (
      <Page width="narrow">
        <PageHeader title="Application sent" description={`${sent.name} is waiting for approval.`} />
        <Message
          title="Pending approval"
          action={
            <LinkButton variant="primary" to={`/partners/${sent.slug}`}>
              Open your partner page
            </LinkButton>
          }
        >
          An admin reads every application. Nothing about {sent.name} is public until it is approved, and you can edit your brand while you
          wait.
        </Message>
      </Page>
    );

  return (
    <Page width="narrow">
      <PageHeader
        back={{ to: "/partners", label: "Partners" }}
        title="Become a partner"
        description="Sponsor a vault with your own brand and pot. Safecrack keeps control of the money and the rules."
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) send.mutate();
        }}
        noValidate
      >
        <Stack gap={5}>
          {err && (
            <Notice tone="danger" title={err.status === 401 ? "Sign in first." : "Couldn't send the application."}>
              {err.status === 401 ? "Open the You tab, sign in, then try again." : err.message}
            </Notice>
          )}
          <Field label="Project name" required>
            {(p) => <Input {...p} value={name} maxLength={PARTNER_LIMITS.nameMax} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field
            label="Your address"
            required
            hint={`Your public page will be at /p/${useSlug || "your-name"}`}
            error={slugP ? PARTNER_SLUG_PROBLEMS[slugP] : undefined}
          >
            {(p) => (
              <Input
                {...p}
                value={useSlug}
                maxLength={PARTNER_LIMITS.slugMax}
                autoCapitalize="none"
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(normalizePartnerSlug(e.target.value));
                }}
              />
            )}
          </Field>
          <Field label="What kind of project" required>
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as PartnerKind)}>
                {PARTNER_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {PARTNER_KIND_LABELS[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Tagline" optional hint={`${tagline.length} of ${PARTNER_LIMITS.taglineMax}`}>
            {(p) => <Input {...p} value={tagline} maxLength={PARTNER_LIMITS.taglineMax} onChange={(e) => setTagline(e.target.value)} />}
          </Field>
          <Field label="About your project" optional hint={`${description.length} of ${PARTNER_LIMITS.descriptionMax}. Plain text only.`}>
            {(p) => (
              <Textarea
                {...p}
                rows={4}
                value={description}
                maxLength={PARTNER_LIMITS.descriptionMax}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Brand colour"
            optional
            hint="A 6-digit hex like #3b82f6. If it is too light or too dark to read on both themes, Safecrack shows its own colour instead."
            error={accentP ?? undefined}
          >
            {(p) => (
              <Input
                {...p}
                value={accent}
                maxLength={7}
                autoCapitalize="none"
                placeholder="#3b82f6"
                onChange={(e) => setAccent(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Links"
            optional
            hint={`One https link per line, up to ${PARTNER_LIMITS.linksMax}. People reach them through Safecrack, so clicks can be counted.`}
            error={badLink ? "Use full https:// links." : tooManyLinks ? `Up to ${PARTNER_LIMITS.linksMax} links.` : undefined}
          >
            {(p) => <Textarea {...p} rows={3} value={links} onChange={(e) => setLinks(e.target.value)} />}
          </Field>
          <Field label="Why Safecrack" optional hint="Only the admin who reads your application sees this.">
            {(p) => <Textarea {...p} rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <Turnstile onToken={onToken} />
          <Button variant="primary" type="submit" wide loading={send.isPending} disabled={!ready}>
            Send application
          </Button>
        </Stack>
      </form>
    </Page>
  );
}
