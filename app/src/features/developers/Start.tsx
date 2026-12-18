import { Card, CodeBlock, Grid, LinkButton, Section, Stack } from "../../components/ui";
import { siteOrigin } from "./origin";

/** The first screen: three steps to a working call, and the widget as the no-code route. */
export function Start() {
  const o = siteOrigin();
  return (
    <Stack gap={6}>
      <Section
        title="Get going in three steps"
        description="Read Safecrack's public vault data from your own app. Everything here is on devnet with play-USDC."
      >
        <Grid min={240}>
          <Card title="1. Make a key">
            <p>
              Sign in, register as a developer, and make a test key. A test key answers from sample data, so you can build before you spend
              any of your quota.
            </p>
            <LinkButton to="/developers/keys" variant="primary">
              Make a key
            </LinkButton>
          </Card>
          <Card title="2. Call the API">
            <p>Send the key in an Authorization header. The health call tells you which tier your key runs under.</p>
            <LinkButton to="/developers/docs">See every call</LinkButton>
          </Card>
          <Card title="3. Or just embed">
            <p>No key needed for the widget. Pick a look, copy two lines of HTML, and your page shows the live vault.</p>
            <LinkButton to="/developers/embed">Build a widget</LinkButton>
          </Card>
        </Grid>
      </Section>
      <Section title="Your first call" level={2}>
        <Stack gap={4}>
          <Grid min={440}>
            <CodeBlock label="Terminal" code={`curl ${o}/api/v1/public/health \\\n  -H "Authorization: Bearer $SAFECRACK_KEY"`} />
            <CodeBlock
              label="Node 20 or newer, no packages"
              code={`const res = await fetch("${o}/api/v1/public/health", {\n  headers: { Authorization: \`Bearer \${process.env.SAFECRACK_KEY}\` },\n});\nconsole.log(res.status, await res.json());`}
            />
          </Grid>
          <p className="fine">Keep the key on your server. Never put a live key in a web page or an app a visitor can open.</p>
        </Stack>
      </Section>
    </Stack>
  );
}
