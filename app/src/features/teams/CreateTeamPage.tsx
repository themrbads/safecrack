// /teams/new: start a team. Name, tag, colour and emblem are presets and short text; no image uploads.
import { TEAM_LIMITS } from "@safecrack/shared/teams";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Button, EmptyState, LinkButton, Notice, Page, PageHeader, Row, Stack } from "../../components/ui";
import { useUi } from "../../state/ui";
import { createTeam, friendly, TeamError } from "./api";
import { checkDraft, EMPTY_DRAFT, type FieldErrors, TeamForm } from "./TeamForm";
import { useSignedIn } from "./parts";

export function CreateTeamPage() {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const { signedIn, ready } = useSignedIn();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useUi((u) => u.say);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found = checkDraft(draft);
    setErrors(found);
    setProblem("");
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const { team } = await createTeam({
        name: draft.name.trim(),
        tag: draft.tag.trim(),
        colour: draft.colour,
        emblem: draft.emblem,
        bio: draft.bio.trim(),
        visibility: draft.visibility,
      });
      void qc.invalidateQueries({ queryKey: ["teams"] });
      say(`${team.name} is ready. Invite your first players.`);
      navigate(`/team/${team.slug}/manage`);
    } catch (err) {
      const field = err instanceof TeamError ? err.details?.field : undefined;
      const msg = friendly(err, "Couldn't start the team. You haven't lost anything. Try again.");
      if (field === "name" || field === "slug") setErrors({ name: msg });
      else if (field === "tag") setErrors({ tag: msg });
      else setProblem(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page width="narrow">
      <PageHeader
        title="Start a team"
        back={{ to: "/teams", label: "Teams" }}
        description={`Up to ${TEAM_LIMITS.membersMax} players. You lead one team and can be on ${TEAM_LIMITS.joinedMax}.`}
      />
      {ready && !signedIn ? (
        <EmptyState
          icon="Alert"
          title="Sign in to start a team"
          action={
            <LinkButton to="/you" variant="primary">
              Sign in
            </LinkButton>
          }
        >
          Your team belongs to your player profile, so we need to know who you are first.
        </EmptyState>
      ) : (
        <form onSubmit={submit} noValidate>
          <Stack gap={5}>
            <TeamForm draft={draft} onChange={setDraft} errors={errors} />
            {problem && <Notice tone="danger">{problem}</Notice>}
            <Row gap={3} split>
              <LinkButton to="/teams" variant="quiet">
                Cancel
              </LinkButton>
              <Button type="submit" variant="primary" loading={busy}>
                Start team
              </Button>
            </Row>
          </Stack>
        </form>
      )}
    </Page>
  );
}
