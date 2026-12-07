import { Card, CodeBlock, Grid, Section, Stack } from "../../components/ui";
import { siteOrigin } from "./origin";

export function Examples() {
  const o = siteOrigin();
  return (
    <Section
      title="Examples"
      description="Small, runnable, and short enough to read in a minute. Both live in the examples folder of the repository."
    >
      <Stack gap={5}>
        <Grid min={400}>
          <Card title="Vault watcher (Node)">
            <p>Prints the pot of the open vault every 10 seconds. Needs Node 20 and nothing else.</p>
            <CodeBlock
              label="Terminal"
              code={`cd examples/node-vault-watcher\nSAFECRACK_URL=${o} SAFECRACK_KEY=sk_test_... node watch.mjs`}
            />
          </Card>
          <Card title="Static page with the widget">
            <p>One HTML file. Open it in a browser or put it on any static host.</p>
            <CodeBlock label="Terminal" code={"cd examples/static-embed\npython3 -m http.server 8080"} />
          </Card>
        </Grid>
        <CodeBlock
          label="The widget in one snippet"
          code={`<div data-safecrack="vault"><a href="${o}/play/?ref=embed">Play on Safecrack</a></div>\n<script async src="${o}/embed.js"></script>`}
        />
      </Stack>
    </Section>
  );
}
