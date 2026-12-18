// /team/:slug/manage: roster and roles, invites (by handle and by link), edit details, hand over, disband.
// Captain and officers only; the server checks the role again on every action.
import { canDo, canRemove, canSetRole, type TeamMemberView, type TeamRole } from "@safecrack/shared/teams";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Row,
  Section,
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { useUi } from "../../state/ui";
import {
  createLink,
  disbandTeam,
  friendly,
  getTeam,
  inviteHandle,
  isMissing,
  manage,
  removeMember,
  revokeInvite,
  setRole,
  transferTeam,
  updateTeam,
  retryOnce,
  TeamError,
} from "./api";
import { dateTimeText, playerName, roleLabel } from "./parts";
import { checkDraft, type FieldErrors, TeamForm, type TeamDraft } from "./TeamForm";

type Confirm = { kind: "remove"; m: TeamMemberView } | { kind: "transfer"; m: TeamMemberView } | { kind: "disband" } | { kind: "edit" };

export function ManagePage() {
  const { slug = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const say = useUi((u) => u.say);
  const [handle, setHandle] = useState("");
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});

  const page = useQuery({ queryKey: ["teams", "page", slug], queryFn: () => getTeam(slug), retry: retryOnce });
  const view = useQuery({
    queryKey: ["teams", "manage", slug],
    queryFn: () => manage(slug),
    retry: retryOnce,
    enabled: !!page.data && canDo(page.data.viewerRole, "invite"),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["teams"] });
  const fail = (fallback: string) => (e: unknown) => say(friendly(e, fallback), "bad");

  const invite = useMutation({
    mutationFn: () => inviteHandle(slug, handle.replace(/^@/, "").trim()),
    onSuccess: () => {
      // The server never says whether the handle exists, so neither do we.
      say("Invite sent, if that player exists");
      setHandle("");
      refresh();
    },
    onError: fail("Couldn't send the invite. Try again."),
  });
  const link = useMutation({
    mutationFn: () => createLink(slug),
    onSuccess: () => {
      say("Invite link made. It works for 7 days.");
      refresh();
    },
    onError: fail("Couldn't make a link. Try again."),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => revokeInvite(slug, id),
    onSuccess: refresh,
    onError: fail("Couldn't cancel the invite. Try again."),
  });
  const role = useMutation({
    mutationFn: (v: { ref: string; role: "officer" | "member" }) => setRole(slug, v.ref, v.role),
    onSuccess: () => {
      say("Role changed");
      refresh();
    },
    onError: fail("Couldn't change the role. Try again."),
  });
  const act = useMutation({
    mutationFn: async (c: Confirm) => {
      if (c.kind === "remove") await removeMember(slug, c.m.ref);
      else if (c.kind === "transfer") await transferTeam(slug, c.m.ref);
      else if (c.kind === "disband") await disbandTeam(slug);
    },
    onSuccess: (_r, c) => {
      setConfirm(null);
      refresh();
      if (c.kind === "disband") {
        say("The team is disbanded");
        navigate("/teams");
      } else say(c.kind === "remove" ? "Member removed" : "Captaincy handed over");
    },
    onError: (e) => {
      setConfirm(null);
      say(friendly(e, "That didn't go through. Nothing changed. Try again."), "bad");
    },
  });
  const save = useMutation({
    mutationFn: (d: TeamDraft) =>
      updateTeam(slug, {
        name: d.name.trim(),
        tag: d.tag.trim(),
        colour: d.colour,
        emblem: d.emblem,
        bio: d.bio.trim(),
        visibility: d.visibility,
      }),
    onSuccess: () => {
      setConfirm(null);
      say("Team details saved");
      refresh();
    },
    onError: (e) => {
      const field = e instanceof TeamError ? e.details?.field : undefined;
      const msg = friendly(e, "Couldn't save. Try again.");
      setErrors(field === "name" ? { name: msg } : field === "tag" ? { tag: msg } : { bio: msg });
    },
  });

  const copy = async (code: string) => {
    const url = `${location.origin}${import.meta.env.BASE_URL}play/team/${slug}?code=${code}`;
    try {
      await navigator.clipboard.writeText(url);
      say("Link copied");
    } catch {
      say("Couldn't copy. Select the link and copy it.", "bad");
    }
  };

  if (page.isPending)
    return (
      <Page>
        <PageHeader title="Manage team" back={{ to: `/team/${slug}`, label: "Team" }} />
        <SkeletonGroup label="Loading">
          <Skeleton h={96} block />
          <Skeleton h={200} block />
        </SkeletonGroup>
      </Page>
    );
  if (page.isError)
    return (
      <Page>
        <PageHeader title="Manage team" back={{ to: "/teams", label: "Teams" }} />
        {isMissing(page.error) ? (
          <EmptyState icon="Alert" title="This team isn't open to you" action={<LinkButton to="/teams">Back to teams</LinkButton>}>
            It may be private or disbanded.
          </EmptyState>
        ) : (
          <ErrorState onRetry={() => void page.refetch()}>We couldn't load this team. Try again.</ErrorState>
        )}
      </Page>
    );

  const { team, viewerRole } = page.data;
  if (!canDo(viewerRole, "invite"))
    return (
      <Page>
        <PageHeader title="Manage team" back={{ to: `/team/${slug}`, label: team.name }} />
        <EmptyState
          icon="Alert"
          title="Only the captain and officers manage a team"
          action={<LinkButton to={`/team/${slug}`}>Back to the team</LinkButton>}
        >
          Ask your captain if you want to help run it.
        </EmptyState>
      </Page>
    );

  const isCaptain = viewerRole === "captain";
  const members = page.data.members;
  const links = view.data?.invites.filter((i) => i.kind === "link") ?? [];
  const handles = view.data?.invites.filter((i) => i.kind === "handle") ?? [];
  const left = view.data?.invitesLeftToday;

  const openEdit = () => {
    setDraft({ name: team.name, tag: team.tag, colour: team.colour, emblem: team.emblem, bio: team.bio, visibility: team.visibility });
    setErrors({});
    setConfirm({ kind: "edit" });
  };

  return (
    <Page width="wide">
      <PageHeader
        title="Manage team"
        back={{ to: `/team/${slug}`, label: team.name }}
        description={`${plural(team.memberCount, "member")} of 25. Invites last 7 days.`}
        actions={isCaptain && <Button onClick={openEdit}>Edit details</Button>}
      />
      {view.isError && !isMissing(view.error) && (
        <ErrorState onRetry={() => void view.refetch()}>We couldn't load invites. Try again.</ErrorState>
      )}
      <Stack gap={6}>
        <Section title="Invite a player" description={left == null ? undefined : `${left} invites left today.`}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (handle.trim().length >= 2) invite.mutate();
            }}
          >
            <Row gap={3} align="end">
              <Field label="Player handle" hint="Their handle, like @ace. We only tell them, never anyone else.">
                {(p) => <Input {...p} value={handle} maxLength={33} autoCapitalize="none" onChange={(e) => setHandle(e.target.value)} />}
              </Field>
              <Button type="submit" variant="primary" loading={invite.isPending} disabled={handle.trim().length < 2}>
                Send invite
              </Button>
            </Row>
          </form>
        </Section>

        <Section
          title="Invite link"
          description="Anyone with the link can join until it's used up or expires. Share it only with people you want on the team."
          actions={
            <Button loading={link.isPending} onClick={() => link.mutate()}>
              Make a link
            </Button>
          }
        >
          {links.length === 0 ? (
            <EmptyState compact title="No active links">
              Make a link to share it in a group chat.
            </EmptyState>
          ) : (
            <List label="Invite links">
              {links.map((i) => (
                <ListRow
                  key={i.id}
                  title={<span className="tm-code">{i.code ?? "Hidden"}</span>}
                  meta={`${i.uses} of ${i.maxUses} used · expires ${dateTimeText(i.expiresAt)}`}
                  trailing={
                    <Row gap={2} className="tm-actions">
                      {i.code && (
                        <Button size="sm" onClick={() => void copy(i.code as string)}>
                          Copy link
                        </Button>
                      )}
                      <Button size="sm" variant="quiet" onClick={() => revoke.mutate(i.id)}>
                        Cancel
                      </Button>
                    </Row>
                  }
                />
              ))}
            </List>
          )}
        </Section>

        {handles.length > 0 && (
          <Section title="Waiting for an answer">
            <List label="Pending invites">
              {handles.map((i) => (
                <ListRow
                  key={i.id}
                  leading={<Avatar name={i.card ? playerName(i.card) : "Player"} />}
                  title={i.card ? playerName(i.card) : "Player"}
                  meta={`Expires ${dateTimeText(i.expiresAt)}`}
                  trailing={
                    <Button size="sm" variant="quiet" onClick={() => revoke.mutate(i.id)}>
                      Cancel invite
                    </Button>
                  }
                />
              ))}
            </List>
          </Section>
        )}

        <Section title="Roster" description="Officers can invite and remove members. Only the captain changes roles.">
          <List label="Roster">
            {members.map((m) => (
              <ListRow
                key={m.ref}
                leading={<Avatar name={playerName(m.card)} />}
                title={
                  <>
                    {playerName(m.card)} {m.you && <span className="fine">(you)</span>}
                  </>
                }
                meta={<Badge tone={m.role === "captain" ? "ink" : "outline"}>{roleLabel(m.role)}</Badge>}
                trailing={
                  <MemberActions m={m} viewer={viewerRole} onRole={(r) => role.mutate({ ref: m.ref, role: r })} onConfirm={setConfirm} />
                }
              />
            ))}
          </List>
        </Section>

        {isCaptain && (
          <Section title="Disband" description="This ends the team for everyone. Its history stays on each player's profile.">
            <Row>
              <Button variant="danger" onClick={() => setConfirm({ kind: "disband" })}>
                Disband team
              </Button>
            </Row>
          </Section>
        )}
      </Stack>

      <Sheet
        open={confirm?.kind === "remove" || confirm?.kind === "transfer" || confirm?.kind === "disband"}
        onClose={() => setConfirm(null)}
        title={
          confirm?.kind === "remove"
            ? `Remove ${playerName(confirm.m.card)}?`
            : confirm?.kind === "transfer"
              ? `Hand the team to ${playerName(confirm.m.card)}?`
              : `Disband ${team.name}?`
        }
        description={
          confirm?.kind === "remove"
            ? "They lose access to the team chat straight away. They can't be invited back for a day."
            : confirm?.kind === "transfer"
              ? "They become captain and you become an officer. Only they can undo it."
              : "Everyone is removed and the team chat closes. This can't be undone."
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant={confirm?.kind === "transfer" ? "primary" : "danger"}
              loading={act.isPending}
              onClick={() => confirm && act.mutate(confirm)}
            >
              {confirm?.kind === "remove" ? "Remove member" : confirm?.kind === "transfer" ? "Hand over" : "Disband team"}
            </Button>
          </>
        }
      />

      <Sheet
        open={confirm?.kind === "edit" && draft !== null}
        onClose={() => setConfirm(null)}
        title="Edit team details"
        size="md"
        footer={
          <>
            <Button variant="quiet" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() => {
                if (!draft) return;
                const found = checkDraft(draft);
                setErrors(found);
                if (Object.keys(found).length === 0) save.mutate(draft);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        {draft && <TeamForm draft={draft} onChange={setDraft} errors={errors} />}
      </Sheet>
      {view.isPending && !view.isError && <Notice>Loading invites…</Notice>}
    </Page>
  );
}

function MemberActions({
  m,
  viewer,
  onRole,
  onConfirm,
}: {
  m: TeamMemberView;
  viewer: TeamRole | null;
  onRole: (r: "officer" | "member") => void;
  onConfirm: (c: Confirm) => void;
}) {
  if (m.you || m.role === "captain") return null;
  return (
    <Row gap={2} className="tm-actions">
      {canSetRole(viewer, m.role, m.role === "officer" ? "member" : "officer") && (
        <Button size="sm" onClick={() => onRole(m.role === "officer" ? "member" : "officer")}>
          {m.role === "officer" ? "Make member" : "Make officer"}
        </Button>
      )}
      {viewer === "captain" && (
        <Button size="sm" onClick={() => onConfirm({ kind: "transfer", m })}>
          Hand over
        </Button>
      )}
      {canRemove(viewer, m.role) && (
        <Button size="sm" variant="quiet" onClick={() => onConfirm({ kind: "remove", m })}>
          Remove
        </Button>
      )}
    </Row>
  );
}
