// Dashboard: settings. Brand text, accent and links; the logo (PNG or WebP, 32 KB, one an hour);
// the team; and which API scopes an admin has allowed on this partner's keys (read only here:
// scopes are checked by public-api's middleware, not a second system).
import { accentProblem, PARTNER_LIMITS, PARTNER_SCOPE_LABELS, safeHttpsUrl } from "@safecrack/shared/partners";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Avatar, Badge, Button, EmptyState, Field, Input, List, ListRow, Notice, Section, Stack, Textarea } from "../../components/ui";
import { useUi } from "../../state/ui";
import { addEditor, type Dashboard, PartnerError, saveBrand, uploadLogo } from "./api";
import { PartnerMark } from "./brand";
import { day } from "./format";

const say = (t: string) => useUi.getState().say(t);
const msg = (e: unknown, fallback: string) => (e instanceof PartnerError ? e.message : fallback);

export function SettingsTab({ d, onChanged }: { d: Dashboard; onChanged: () => void }) {
  return (
    <Stack gap={6}>
      <BrandForm d={d} onChanged={onChanged} />
      <LogoForm d={d} onChanged={onChanged} />
      <Team d={d} onChanged={onChanged} />
      <ApiAccess d={d} />
    </Stack>
  );
}

function BrandForm({ d, onChanged }: { d: Dashboard; onChanged: () => void }) {
  const p = d.partner;
  const [tagline, setTagline] = useState(p.tagline);
  const [description, setDescription] = useState(p.description);
  const [accent, setAccent] = useState(p.accent ?? "");
  const [links, setLinks] = useState(p.links.join("\n"));
  const list = links
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const accentP = accent ? accentProblem(accent.trim()) : null;
  const badLink = list.find((l) => !safeHttpsUrl(l));
  const save = useMutation({
    mutationFn: () => saveBrand(p.slug, { tagline, description, links: list, ...(accent ? { accent: accent.trim() } : {}) }),
    onSuccess: () => {
      say("Brand saved.");
      onChanged();
    },
  });
  return (
    <Section title="Brand" description="Shown on your public page and your sponsored vault, next to the Safecrack mark. Plain text only.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!accentP && !badLink) save.mutate();
        }}
      >
        <Stack gap={4}>
          {save.error && <Notice tone="danger">{msg(save.error, "Couldn't save. Try again.")}</Notice>}
          <Field label="Tagline" hint={`${tagline.length} of ${PARTNER_LIMITS.taglineMax}`}>
            {(f) => <Input {...f} value={tagline} maxLength={PARTNER_LIMITS.taglineMax} onChange={(e) => setTagline(e.target.value)} />}
          </Field>
          <Field label="About" hint={`${description.length} of ${PARTNER_LIMITS.descriptionMax}`}>
            {(f) => (
              <Textarea
                {...f}
                rows={4}
                value={description}
                maxLength={PARTNER_LIMITS.descriptionMax}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>
          <Field label="Brand colour" hint="A 6-digit hex like #3b82f6." error={accentP ?? undefined}>
            {(f) => <Input {...f} value={accent} maxLength={7} autoCapitalize="none" onChange={(e) => setAccent(e.target.value)} />}
          </Field>
          <Field label="Links" hint="One https link per line, up to 5." error={badLink ? "Use full https:// links." : undefined}>
            {(f) => <Textarea {...f} rows={3} value={links} onChange={(e) => setLinks(e.target.value)} />}
          </Field>
          <div className="pt-actions">
            <Button variant="primary" type="submit" loading={save.isPending} disabled={!!accentP || !!badLink}>
              Save brand
            </Button>
          </div>
        </Stack>
      </form>
    </Section>
  );
}

function LogoForm({ d, onChanged }: { d: Dashboard; onChanged: () => void }) {
  const p = d.partner;
  const [file, setFile] = useState<File | null>(null);
  const tooBig = !!file && file.size > d.limits.logoMaxBytes;
  const up = useMutation({
    mutationFn: () => uploadLogo(p.slug, file as File),
    onSuccess: () => {
      say("Logo saved.");
      setFile(null);
      onChanged();
    },
  });
  return (
    <Section
      title="Logo"
      description={`PNG or WebP, up to ${d.limits.logoMaxBytes / 1024} KB. One upload an hour. No SVG and no links to other sites, so nobody can track visitors with it.`}
    >
      <Stack gap={4}>
        {up.error && <Notice tone="danger">{msg(up.error, "Couldn't save the logo. Try again.")}</Notice>}
        <PartnerMark slug={p.slug} name={p.name} hasLogo={p.hasLogo} />
        <Field label="Choose a logo" error={tooBig ? "That file is over 32 KB." : undefined}>
          {(f) => <Input {...f} type="file" accept="image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <div className="pt-actions">
          <Button variant="primary" loading={up.isPending} disabled={!file || tooBig} onClick={() => up.mutate()}>
            Upload logo
          </Button>
        </div>
      </Stack>
    </Section>
  );
}

function Team({ d, onChanged }: { d: Dashboard; onChanged: () => void }) {
  const [wallet, setWallet] = useState("");
  const isOwner = d.team.some((m) => m.you && m.role === "owner");
  const add = useMutation({
    mutationFn: () => addEditor(d.partner.slug, wallet.trim()),
    onSuccess: () => {
      say("Editor added.");
      setWallet("");
      onChanged();
    },
  });
  return (
    <Section title="Team" description="Editors can change the brand and run campaigns. Only you, the owner, can add them.">
      <Stack gap={4}>
        <List label="Team">
          {d.team.map((m, i) => {
            const c = m.card;
            const name = c?.displayName ?? c?.handle ?? (m.you ? "You" : "Team member");
            return (
              <ListRow
                // biome-ignore lint/suspicious/noArrayIndexKey: team rows have no id, wallets never leave the API
                key={`${i}-${name}`}
                leading={<Avatar name={name} size="sm" />}
                title={m.you && name !== "You" ? `${name} (you)` : name}
                meta={m.role === "owner" ? "Owner" : "Editor"}
              />
            );
          })}
        </List>
        {isOwner && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (wallet.trim()) add.mutate();
            }}
          >
            <Stack gap={3}>
              {add.error && <Notice tone="danger">{msg(add.error, "Couldn't add them. Check the address.")}</Notice>}
              <Field label="Add an editor" hint="Their wallet address. They sign in with it.">
                {(f) => (
                  <Input
                    {...f}
                    className="mono"
                    value={wallet}
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(e) => setWallet(e.target.value)}
                  />
                )}
              </Field>
              <div className="pt-actions">
                <Button type="submit" loading={add.isPending} disabled={!wallet.trim()}>
                  Add editor
                </Button>
              </div>
            </Stack>
          </form>
        )}
      </Stack>
    </Section>
  );
}

function ApiAccess({ d }: { d: Dashboard }) {
  const grants = d.keys.grants;
  return (
    <Section
      title="API access"
      description="An admin decides which scopes your API keys carry. Keys come from the developer portal; this shows what each one may do."
    >
      <Stack gap={4}>
        {d.partner.status !== "approved" && (
          <Notice tone="info">Keys work once you are approved. A suspended partner's keys stop working.</Notice>
        )}
        {grants.length === 0 ? (
          <EmptyState compact title="No keys have partner scopes yet">
            Ask a Safecrack admin to add scopes to one of your keys.
          </EmptyState>
        ) : (
          <List label="Keys and scopes">
            {grants.map((g) => (
              <ListRow
                key={g.keyId}
                title={<span className="mono">{g.keyId}</span>}
                meta={
                  <span className="pt-scope">
                    {g.scopes.length === 0
                      ? "No scopes"
                      : g.scopes.map((s) => (
                          <Badge key={s} tone="outline">
                            {s}
                          </Badge>
                        ))}
                  </span>
                }
                trailing={<span className="pt-fine">{day(g.grantedAt)}</span>}
              />
            ))}
          </List>
        )}
        <details>
          <summary>What each scope allows</summary>
          <ul className="pt-fine">
            {d.keys.available.map((s) => (
              <li key={s}>
                <span className="mono">{s}</span>: {PARTNER_SCOPE_LABELS[s]}
              </li>
            ))}
          </ul>
        </details>
      </Stack>
    </Section>
  );
}
