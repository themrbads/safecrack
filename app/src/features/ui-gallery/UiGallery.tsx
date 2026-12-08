import { useState } from "react";
import { Navigate } from "react-router";
import { Pins } from "../../components/Pins";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Field,
  Grid,
  IconButton,
  Input,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Prose,
  Row,
  Section,
  Select,
  Sheet,
  Skeleton,
  SkeletonGroup,
  SkeletonText,
  Stack,
  Stat,
  StatGrid,
  CodeBlock,
  Table,
  Switch,
  TabPanel,
  Tabs,
  Textarea,
  Toast,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import * as theme from "../../lib/theme";
import { DataDemo } from "./DataDemo";

/**
 * Every shared part on one page, for checking light and dark at 1440 and 400 px.
 * Two gates: the build (dev server, or a build made with VITE_UI_GALLERY=1, which CI does for e2e)
 * and the flag ui_gallery. A production build has the first gate shut, so `?flags=ui_gallery` does nothing there.
 */
const BUILT_IN = import.meta.env.DEV || import.meta.env.VITE_UI_GALLERY === "1";

export function UiGallery() {
  const flag = useFlag("ui_gallery");
  const on = BUILT_IN && flag;
  const [tab, setTab] = useState("day");
  const [sheet, setSheet] = useState(false);
  const [ask, setAsk] = useState(false);
  const [sw, setSw] = useState(true);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  if (!on) return <Navigate to="/" replace />;
  const bad = name.length > 0 && name.length < 3 ? "Use at least 3 characters." : undefined;

  return (
    <Page width="wide">
      <PageHeader
        title="UI gallery"
        description="Every shared part in one place. Check both themes at 1440 and 400 px before you ship a screen."
        actions={<Button onClick={theme.toggle}>Switch theme</Button>}
        back={{ to: "/", label: "Back to the vault" }}
      />

      <Section title="Buttons">
        <Row>
          <Button variant="primary">Lock ticket</Button>
          <Button>Secondary</Button>
          <Button variant="quiet">Quiet</Button>
          <Button variant="danger">Delete</Button>
          <Button variant="primary" loading={busy} onClick={() => setBusy(true)}>
            {busy ? "Sending" : "Click to load"}
          </Button>
          <Button disabled>Disabled</Button>
          <Button size="sm">Small</Button>
          <Button aria-pressed>Selected choice</Button>
          <Button aria-pressed={false}>Other choice</Button>
          <Button aria-pressed>Pressed (toggle)</Button>
          <LinkButton to="/you" variant="secondary">
            Link button
          </LinkButton>
          <IconButton icon="Search" label="Search" />
          <IconButton icon="Bell" label="Alerts" pressed />
        </Row>
      </Section>

      <Section title="Cards, stats and badges">
        <Grid min={260}>
          <Card
            title="Flat card"
            actions={
              <Badge tone="signal" dot>
                Live
              </Badge>
            }
          >
            <p>The default surface. A line around it, no shadow.</p>
          </Card>
          <Card tone="raised" title="Raised card">
            <StatGrid>
              <Stat label="Pot" value="1,250.00" hint="play-USDC" />
              <Stat label="Hit rate" value="62%" tone="hit" />
            </StatGrid>
          </Card>
          <Card tone="sunken" title="Sunken card">
            <Row>
              <Badge>Neutral</Badge>
              <Badge tone="ink">Locked</Badge>
              <Badge tone="outline">Open</Badge>
              <Badge tone="hit">Paid</Badge>
              <Badge tone="signal">Last call</Badge>
              <Badge tone="danger">Failed</Badge>
            </Row>
          </Card>
          <Card to="/you" title="Clickable card">
            <p>The whole card is a link.</p>
          </Card>
        </Grid>
      </Section>

      <Section title="Tabs">
        <Stack>
          <Tabs
            idBase="g"
            label="Period"
            value={tab}
            onChange={setTab}
            items={[
              { id: "day", label: "Today" },
              { id: "week", label: "This week", count: 4 },
              { id: "all", label: "All time" },
              { id: "off", label: "Season", disabled: true },
            ]}
          />
          <TabPanel idBase="g" id="day" value={tab}>
            <p>Today's results.</p>
          </TabPanel>
          <TabPanel idBase="g" id="week" value={tab}>
            <p>This week's results.</p>
          </TabPanel>
          <TabPanel idBase="g" id="all" value={tab}>
            <p>Everything so far.</p>
          </TabPanel>
        </Stack>
      </Section>

      <Section title="Form">
        <Grid min={280}>
          <Stack>
            <Field label="Handle" hint="Letters and numbers. You can change it later." error={bad}>
              {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="yourname" />}
            </Field>
            <Field label="Asset">
              {(p) => (
                <Select {...p} defaultValue="sol">
                  <option value="sol">SOL</option>
                  <option value="btc">BTC</option>
                </Select>
              )}
            </Field>
            <Field label="Note" optional>
              {(p) => <Textarea {...p} />}
            </Field>
          </Stack>
          <Stack gap={2}>
            <Switch label="Round results" checked={sw} onChange={setSw} />
            <Checkbox label="Send me the weekly summary" defaultChecked />
            <Field label="Disabled">{(p) => <Input {...p} disabled value="Can't edit" readOnly />}</Field>
          </Stack>
        </Grid>
      </Section>

      <Section title="Lists and avatars">
        <Grid min={320}>
          <List label="Players">
            <ListRow
              leading={<Avatar name="Ada Lovelace" />}
              title="Ada Lovelace"
              meta="Level 7 · 12 calls right"
              trailing={<Badge tone="hit">+24.00</Badge>}
              to="/you"
            />
            <ListRow leading={<Avatar name="grace_h" />} title="grace_h" meta="Level 4" trailing="3rd" onClick={() => undefined} />
            <ListRow leading={<Avatar name="Kay" src="/broken.png" />} title="Kay (picture missing)" meta="Falls back to initials" />
          </List>
          <Stack>
            <Row>
              <Avatar name="Ada Lovelace" size="sm" />
              <Avatar name="Ada Lovelace" />
              <Avatar name="Ada Lovelace" size="lg" />
            </Row>
            <Pins picks={0b10110} />
          </Stack>
        </Grid>
      </Section>

      <Section title="Notices and toasts">
        <Stack gap={3}>
          <Notice>Plain information.</Notice>
          <Notice tone="signal" title="Heads up.">
            This vault locks in 30 seconds.
          </Notice>
          <Notice tone="danger" title="Couldn't send.">
            Your wallet wasn't charged.
          </Notice>
          <Notice tone="hit">Your ticket landed.</Notice>
          <Toast>Ticket sent</Toast>
          <Toast kind="bad" onDismiss={() => undefined}>
            Couldn't reach the server
          </Toast>
        </Stack>
      </Section>

      <Section title="Empty, error and loading">
        <Grid min={300}>
          <Card>
            <EmptyState icon="Inbox" title="No alerts yet" action={<LinkButton to="/">Play a vault</LinkButton>}>
              When a vault you played settles, it shows up here.
            </EmptyState>
          </Card>
          <Card>
            <EmptyState level={2} icon="Info" title="Whole-screen state (h2)">
              Use level 2 when the state is the page itself, so the heading order stays h1 then h2.
            </EmptyState>
          </Card>
          <Card>
            <ErrorState onRetry={() => undefined} />
          </Card>
          <Card>
            <SkeletonGroup>
              <Skeleton w="40%" h={20} />
              <SkeletonText />
              <Skeleton h={80} block />
            </SkeletonGroup>
          </Card>
        </Grid>
      </Section>

      <DataDemo />

      <Section title="Code block and table">
        <Grid min={420}>
          <CodeBlock
            label="Terminal"
            code={'curl https://example.com/api/v1/public/health \\\n  -H "Authorization: Bearer $SAFECRACK_KEY"'}
          />
          <Table
            label="Example table"
            head={["Who", "Per minute", "Notes"]}
            rows={[
              ["No key", "20", "A small read-only part."],
              ["Test key", "30", "Sample data only."],
              ["Free key", "60", "Up to 3 live keys."],
            ]}
          />
        </Grid>
      </Section>

      <Section title="Sheet">
        <Row>
          <Button onClick={() => setSheet(true)}>Open sheet</Button>
        </Row>
        <Sheet
          open={sheet}
          onClose={() => setSheet(false)}
          title="Report this post"
          description="Tell us what is wrong. A person reads every report."
          footer={
            <>
              <Button variant="quiet" onClick={() => setSheet(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => setSheet(false)}>
                Send report
              </Button>
            </>
          }
        >
          <Field label="What happened?">{(p) => <Textarea {...p} />}</Field>
        </Sheet>
      </Section>

      <Section title="Sheet that needs an answer">
        <Row>
          <Button onClick={() => setAsk(true)}>Open question</Button>
        </Row>
        <Sheet
          open={ask}
          dismissible={false}
          onClose={() => setAsk(false)}
          title="Before you play"
          footer={
            <Button variant="primary" onClick={() => setAsk(false)}>
              Continue
            </Button>
          }
        >
          <p>With dismissible false there is no close button, and Escape and a tap outside do nothing.</p>
        </Sheet>
      </Section>

      <Section title="Prose">
        <Prose>
          <p>Long reading text keeps to a readable line length, with space between paragraphs.</p>
          <h3>A sub-heading</h3>
          <ul>
            <li>Lists stay compact.</li>
            <li>
              Links are underlined: <a href="/play/legal/terms">Terms</a>.
            </li>
          </ul>
        </Prose>
      </Section>
    </Page>
  );
}
