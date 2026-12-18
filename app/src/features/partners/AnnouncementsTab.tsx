// Dashboard: announcements. One a day, 280 characters. It reaches the vault page and followers only
// after an admin approves it; nobody who didn't follow the partner is ever messaged.
import { PARTNER_LIMITS } from "@safecrack/shared/partners";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Badge, Button, EmptyState, Field, Input, List, ListRow, Notice, Section, Stack, Textarea } from "../../components/ui";
import { useUi } from "../../state/ui";
import { type AnnouncementRow, type Dashboard, PartnerError, postAnnouncement } from "./api";
import { day } from "./format";

const STATUS: Record<AnnouncementRow["status"], { tone: "neutral" | "hit" | "danger"; text: string }> = {
  pending: { tone: "neutral", text: "Waiting for an admin" },
  approved: { tone: "hit", text: "Approved" },
  rejected: { tone: "danger", text: "Not approved" },
};

export function AnnouncementsTab({ d, onChanged }: { d: Dashboard; onChanged: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const p = d.partner;
  const send = useMutation({
    mutationFn: () => postAnnouncement(p.slug, { title, body }),
    onSuccess: () => {
      useUi.getState().say("Sent to an admin. It goes out once approved.");
      setTitle("");
      setBody("");
      onChanged();
    },
  });
  const ready = p.status === "approved" && title.trim().length >= 3 && body.trim().length >= 3;
  return (
    <Stack gap={6}>
      <Section
        title="Write an announcement"
        description="One a day. An admin reads it first, then it shows on your vault page and goes to people who follow you."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) send.mutate();
          }}
        >
          <Stack gap={4}>
            {send.error && (
              <Notice tone="danger">{send.error instanceof PartnerError ? send.error.message : "Couldn't send it. Try again."}</Notice>
            )}
            {p.status !== "approved" && <Notice tone="info">Announcements open once you are approved.</Notice>}
            <Field label="Headline" required>
              {(f) => (
                <Input {...f} value={title} maxLength={PARTNER_LIMITS.announcementTitleMax} onChange={(e) => setTitle(e.target.value)} />
              )}
            </Field>
            <Field label="Message" required hint={`${body.length} of ${d.limits.announcementMax}. Plain text.`}>
              {(f) => (
                <Textarea {...f} rows={3} maxLength={d.limits.announcementMax} value={body} onChange={(e) => setBody(e.target.value)} />
              )}
            </Field>
            <div className="pt-actions">
              <Button variant="primary" type="submit" loading={send.isPending} disabled={!ready}>
                Send for approval
              </Button>
            </div>
          </Stack>
        </form>
      </Section>
      <Section title="Your announcements">
        {d.announcements.length === 0 ? (
          <EmptyState compact title="Nothing written yet">
            Your first announcement will show here with its status.
          </EmptyState>
        ) : (
          <List label="Announcements">
            {d.announcements.map((a) => (
              <ListRow
                key={a.id}
                title={a.title}
                meta={`${day(a.created_at)} · ${a.body}${a.admin_note ? ` · Admin: ${a.admin_note}` : ""}`}
                trailing={<Badge tone={STATUS[a.status].tone}>{STATUS[a.status].text}</Badge>}
              />
            ))}
          </List>
        )}
      </Section>
    </Stack>
  );
}
