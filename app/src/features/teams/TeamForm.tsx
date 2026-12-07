// The fields of a team: name, tag, colour, emblem, bio, visibility, with a live crest preview.
// Used by "Start a team" and by the captain's "Edit details" sheet.
import {
  TEAM_COLOURS,
  TEAM_EMBLEMS,
  TEAM_LIMITS,
  TEAM_NAME_PROBLEMS,
  type TeamColour,
  type TeamEmblem,
  type TeamVisibility,
  teamNameProblem,
} from "@safecrack/shared/teams";
import { Field, Input, Select, Stack, Textarea, Card } from "../../components/ui";
import { COLOUR_LABELS, Crest, EMBLEM_LABELS } from "./Crest";

export interface TeamDraft {
  name: string;
  tag: string;
  colour: TeamColour;
  emblem: TeamEmblem;
  bio: string;
  visibility: TeamVisibility;
}

export const EMPTY_DRAFT: TeamDraft = { name: "", tag: "", colour: "slate", emblem: "vault", bio: "", visibility: "public" };

export type FieldErrors = Partial<Record<keyof TeamDraft, string>>;

/** The same checks the server makes on name and tag, so most mistakes show before sending. */
export function checkDraft(d: TeamDraft): FieldErrors {
  const e: FieldErrors = {};
  if (d.name.trim()) {
    const p = teamNameProblem(d.name);
    if (p) e.name = TEAM_NAME_PROBLEMS[p];
  } else e.name = "Give your team a name.";
  const tag = d.tag.trim();
  if (tag.length < TEAM_LIMITS.tagMin || tag.length > TEAM_LIMITS.tagMax || !/^[A-Za-z0-9]+$/.test(tag)) {
    e.tag = `Use ${TEAM_LIMITS.tagMin} to ${TEAM_LIMITS.tagMax} letters or numbers.`;
  }
  return e;
}

function Picker<T extends string>({
  legend,
  name,
  options,
  value,
  onChange,
  labels,
  render,
}: {
  legend: string;
  name: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  labels: Record<T, string>;
  render: (v: T) => React.ReactNode;
}) {
  return (
    <fieldset className="tm-picks">
      <legend className="ui-field-label">{legend}</legend>
      {options.map((o) => (
        <label key={o} className="tm-pick" title={labels[o]}>
          <input type="radio" name={name} value={o} checked={value === o} onChange={() => onChange(o)} aria-label={labels[o]} />
          {render(o)}
        </label>
      ))}
    </fieldset>
  );
}

export function TeamForm({
  draft,
  onChange,
  errors = {},
}: {
  draft: TeamDraft;
  onChange: (next: TeamDraft) => void;
  errors?: FieldErrors;
}) {
  const set = <K extends keyof TeamDraft>(k: K, v: TeamDraft[K]) => onChange({ ...draft, [k]: v });
  return (
    <Stack gap={5}>
      <Card tone="sunken">
        <div className="tm-preview">
          <Crest colour={draft.colour} emblem={draft.emblem} size="lg" />
          <Stack gap={1}>
            <b>{draft.name.trim() || "Your team name"}</b>
            <span className="tm-tag">[{draft.tag.trim().toUpperCase() || "TAG"}]</span>
          </Stack>
        </div>
      </Card>
      <Field label="Team name" hint={`${TEAM_LIMITS.nameMin} to ${TEAM_LIMITS.nameMax} characters.`} error={errors.name} required>
        {(p) => <Input {...p} value={draft.name} maxLength={TEAM_LIMITS.nameMax} onChange={(e) => set("name", e.target.value)} />}
      </Field>
      <Field label="Tag" hint="Shown after the name, like [FOX]." error={errors.tag} required>
        {(p) => (
          <Input
            {...p}
            value={draft.tag}
            maxLength={TEAM_LIMITS.tagMax}
            autoCapitalize="characters"
            onChange={(e) => set("tag", e.target.value.toUpperCase())}
          />
        )}
      </Field>
      <Picker
        legend="Colour"
        name="tm-colour"
        options={TEAM_COLOURS}
        value={draft.colour}
        onChange={(v) => set("colour", v)}
        labels={COLOUR_LABELS}
        render={(c) => <Crest colour={c} emblem={draft.emblem} size="sm" />}
      />
      <Picker
        legend="Emblem"
        name="tm-emblem"
        options={TEAM_EMBLEMS}
        value={draft.emblem}
        onChange={(v) => set("emblem", v)}
        labels={EMBLEM_LABELS}
        render={(e) => <Crest colour={draft.colour} emblem={e} size="sm" />}
      />
      <Field label="About" hint={`Up to ${TEAM_LIMITS.bioMax} characters. Plain text.`} error={errors.bio} optional>
        {(p) => <Textarea {...p} value={draft.bio} maxLength={TEAM_LIMITS.bioMax} onChange={(e) => set("bio", e.target.value)} />}
      </Field>
      <Field
        label="Who can see the team"
        hint={
          draft.visibility === "public" ? "Anyone can see the team, its roster and its ranking." : "Only members can see the team page."
        }
      >
        {(p) => (
          <Select {...p} value={draft.visibility} onChange={(e) => set("visibility", e.target.value as TeamVisibility)}>
            <option value="public">Public</option>
            <option value="private">Private</option>
          </Select>
        )}
      </Field>
    </Stack>
  );
}
