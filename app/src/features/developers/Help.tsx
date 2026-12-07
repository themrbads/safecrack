import { Section } from "../../components/ui";

const ROWS: [string, string, string][] = [
  [
    "401",
    "The key is missing, mistyped, or revoked.",
    "Send it as Authorization: Bearer sk_... and check for a stray space or a new line.",
  ],
  ["403", "The key does not have the scope for that call.", "Make a new key with the scope you need."],
  [
    "404",
    "That vault, player or page does not exist, or it is private.",
    "Private profiles and hidden wallets look the same as missing ones.",
  ],
  ["429", "You went over a limit.", "Wait for the Retry-After seconds. Cache answers and poll less often."],
  ["5xx", "A problem on Safecrack's side.", "Try again in a minute. Your key is fine."],
  [
    "The widget is blank",
    "The page's own rules may block frames, or the script did not load.",
    "A visitor still sees the plain Play link inside the snippet. Check your page's Content-Security-Policy allows frame-src for this site.",
  ],
  [
    "The widget is the wrong height",
    "Your page blocks the message the widget sends to resize itself.",
    "Give the div a min-height and keep the loader script on the same page as the div.",
  ],
];

export function Help() {
  return (
    <Section title="Help" description="Find your symptom, then the usual fix.">
      <div className="dev-scroll">
        <table className="dev-table">
          <thead>
            <tr>
              <th scope="col">You see</th>
              <th scope="col">Usually</th>
              <th scope="col">Do this</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([a, b, c]) => (
              <tr key={a}>
                <td>{a}</td>
                <td>{b}</td>
                <td>{c}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
