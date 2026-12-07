import { Notice, Section, Stack } from "../../components/ui";

const ROWS: [string, string, string, string][] = [
  ["No key", "20 a minute per address", "none", "A small read-only part of the API."],
  ["Test key (sk_test_)", "30 a minute", "1,000", "Answers come from sample data, never live data."],
  ["Free key (sk_live_)", "60 a minute", "5,000", "Up to 3 live keys and 3 test keys per developer."],
  ["Partner key", "600 a minute", "100,000", "Set by the Safecrack team after you ask."],
  [
    "Widget",
    "30 a minute per visitor",
    "none",
    "900 a minute for all visitors of one site. It refreshes every 10 seconds while on screen.",
  ],
];

export function Limits() {
  return (
    <Stack gap={6}>
      <Section
        title="Limits"
        description="Safecrack runs on free hosting, so every limit is small on purpose. They are the same for everyone at a tier."
      >
        <div className="dev-scroll">
          <table className="dev-table">
            <thead>
              <tr>
                <th scope="col">Who</th>
                <th scope="col">Per minute</th>
                <th scope="col">Per day</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map(([who, min, day, note]) => (
                <tr key={who}>
                  <td>{who}</td>
                  <td>{min}</td>
                  <td>{day}</td>
                  <td>{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="When you go over" level={2}>
        <Notice tone="info" title="Answer 429.">
          The response has a Retry-After header in seconds. Wait that long, then try again. Do not retry in a tight loop: it only keeps you
          blocked longer.
        </Notice>
      </Section>
      <Section title="What is never in the data" level={2}>
        <p>
          Players who hide their wallet never appear, in any field. Private profiles answer 404. Only totals are shared about tickets, never
          one player's picks.
        </p>
      </Section>
    </Stack>
  );
}
