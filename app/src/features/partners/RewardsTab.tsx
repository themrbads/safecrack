// Dashboard: reward configuration for one campaign. XP and a badge for "played the sponsored vault"
// and "won it". They go to progression as events with deterministic ids, so none pays twice. The
// Worker sends no money and no tokens (ADR 0030).
import { NO_REWARDS, type RewardConfig } from "@safecrack/shared/partners";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, EmptyState, Field, Grid, Input, Notice, Card, Section, Stack } from "../../components/ui";
import { useUi } from "../../state/ui";
import { type CampaignView, PartnerError, saveRewards } from "./api";

export function RewardsTab({ slug, campaign, onChanged }: { slug: string; campaign: CampaignView | null; onChanged: () => void }) {
  const [cfg, setCfg] = useState<RewardConfig>(NO_REWARDS);
  useEffect(() => setCfg(campaign?.rewards ?? NO_REWARDS), [campaign]);
  const save = useMutation({
    mutationFn: () => saveRewards(slug, campaign?.id ?? "", cfg),
    onSuccess: () => {
      useUi.getState().say("Rewards saved.");
      onChanged();
    },
  });
  if (!campaign)
    return (
      <EmptyState icon="Info" title="No campaign to reward">
        Set rewards once you have a campaign.
      </EmptyState>
    );
  const set = (k: "played" | "won", f: "xp" | "badge", v: string) =>
    setCfg((c) => ({ ...c, [k]: { ...c[k], [f]: f === "xp" ? Math.max(0, Math.round(Number(v) || 0)) : v } }));
  return (
    <Section
      title="Rewards"
      description={`For "${campaign.title}". XP and a badge only: Safecrack never sends money or tokens from the server.`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Stack gap={5}>
          {save.error && (
            <Notice tone="danger">{save.error instanceof PartnerError ? save.error.message : "Couldn't save. Try again."}</Notice>
          )}
          <Grid min={280}>
            {(["played", "won"] as const).map((k) => (
              <Card key={k} title={k === "played" ? "Played the vault" : "Won the vault"}>
                <Stack gap={4}>
                  <Field label="XP" hint={k === "played" ? "0 to 50, once per player" : "0 to 200, once per player"}>
                    {(f) => (
                      <Input
                        {...f}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={k === "played" ? 50 : 200}
                        value={cfg[k].xp}
                        onChange={(e) => set(k, "xp", e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Badge name" optional hint="Up to 24 characters">
                    {(f) => <Input {...f} maxLength={24} value={cfg[k].badge} onChange={(e) => set(k, "badge", e.target.value)} />}
                  </Field>
                </Stack>
              </Card>
            ))}
          </Grid>
          <div className="pt-actions">
            <Button variant="primary" type="submit" loading={save.isPending}>
              Save rewards
            </Button>
          </div>
        </Stack>
      </form>
    </Section>
  );
}
