// The moderator's "why held" row on a queue item (roadmap 7.4, F7.4.05, 06). Behind `ai_moderation`.
// The helper only ever holds; a person decides. "Hold was wrong" marks feed the next tuning pass.
import type { AiNote, AiNotesResponse } from "@safecrack/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, Notice, Row, Stack } from "../../components/ui";
import { AiApiError, retryUnlessAbsent } from "../../lib/ai-api";
import { useFlag } from "../../lib/flags";
import { aiFeedback, aiNotes } from "./api";

const LABEL_TEXT: Record<string, string> = { spam: "Spam", scam: "Scam", harassment: "Harassment", off_topic: "Off topic" };

/** One batch read for a page of queue items. Items without a note are simply not in the map. */
export function useAiNotes(items: { targetKind: string; targetId: string }[] | null): Map<string, AiNote> {
  const on = useFlag("ai_moderation");
  const targets = (items ?? []).slice(0, 40).map((i) => `${i.targetKind}:${i.targetId}`);
  const q = useQuery({
    queryKey: ["ai-notes", targets.join(",")],
    queryFn: () => aiNotes(targets),
    enabled: on && targets.length > 0,
    retry: retryUnlessAbsent,
  });
  return new Map((q.data?.notes ?? []).map((n) => [`${n.kind}:${n.id}`, n]));
}

export function ModAiRow({ note }: { note: AiNote | undefined }) {
  const on = useFlag("ai_moderation");
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (verdict: "right" | "wrong") => aiFeedback({ kind: note?.kind ?? "", id: note?.id ?? "", verdict }),
    onSuccess: (_r, verdict) => {
      if (!note) return;
      qc.setQueriesData<AiNotesResponse>(
        { queryKey: ["ai-notes"] },
        (old) => old && { notes: old.notes.map((n) => (n.kind === note.kind && n.id === note.id ? { ...n, verdict } : n)) },
      );
    },
  });
  if (!on || !note) return null;
  const err = m.error instanceof AiApiError ? m.error : null;
  return (
    <Card tone="sunken" title="Why this was held" titleLevel={3}>
      <Stack gap={3}>
        <Row gap={2}>
          {note.labels.map((l) => (
            <Badge key={l} tone="outline">
              {LABEL_TEXT[l] ?? l}
            </Badge>
          ))}
          <Badge>AI helper</Badge>
        </Row>
        <p>{note.why}</p>
        <Row gap={2}>
          <Button size="sm" aria-pressed={note.verdict === "right"} disabled={m.isPending} onClick={() => m.mutate("right")}>
            Hold was right
          </Button>
          <Button size="sm" aria-pressed={note.verdict === "wrong"} disabled={m.isPending} onClick={() => m.mutate("wrong")}>
            Hold was wrong
          </Button>
          {note.verdict && <Badge tone="ink">Marked {note.verdict}</Badge>}
        </Row>
        {err && <Notice tone="danger">Couldn't save that. Try again.</Notice>}
        <p className="fine">The helper can only hold a post for review. It never removes anything. You decide.</p>
      </Stack>
    </Card>
  );
}
