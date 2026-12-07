import { Card, Grid, Notice, Section, Stack, Table } from "../../components/ui";

const ROWS: string[][] = [
  ["No key", "20 per address", "none", "A small read-only part of the API."],
  ["Test key (sk_test_)", "30", "1,000", "Answers come from sample data, never live data."],
  ["Free key (sk_live_)", "60", "5,000", "Up to 3 live keys and 3 test keys per developer."],
  ["Partner key", "600", "100,000", "Set by the Safecrack team after you ask."],
  ["Widget", "30 per visitor", "none", "900 a minute for all visitors of one site. It refreshes every 10 seconds while on screen."],
];

export function Limits() {
  return (
    <Stack gap={6}>
      <Section
        title="Limits"
        description="Safecrack runs on free hosting, so every limit is small on purpose. They are the same for everyone at a tier."
      >
        <Table label="Limits by tier" head={["Who", "Per minute", "Per day", "Notes"]} rows={ROWS} />
      </Section>
      <Grid min={320} gap={5}>
        <Card title="When you go over" titleLevel={2}>
          <Stack gap={3}>
            <Notice tone="info" title="Answer 429.">
              The response has a Retry-After header in seconds. Wait that long, then try again. Do not retry in a tight loop: it only keeps
              you blocked longer.
            </Notice>
            <p>
              Treat each number as a ceiling to stay under, not an exact line. Counts are kept on free hosting where they are approximate,
              so you may be slowed a little sooner or later than the table says.
            </p>
          </Stack>
        </Card>
        <Card title="What is never in the data" titleLevel={2}>
          <p>
            Players who hide their wallet never appear, in any field. Private profiles answer 404. Only totals are shared about tickets,
            never one player's picks.
          </p>
        </Card>
      </Grid>
    </Stack>
  );
}
