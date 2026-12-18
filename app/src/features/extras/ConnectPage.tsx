// /connect: take Safecrack to your phone (a QR code) and to your chats (Telegram and Discord).
// Two flags: `solana_pay` shows the QR card, `bots` shows the chat bots. With neither on, home.
import { Navigate } from "react-router";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LinkButton,
  List,
  ListRow,
  Notice,
  Page,
  PageHeader,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { useUi } from "../../state/ui";
import { extrasBase } from "./api";
import { useBotsStatus } from "./hooks";
import { QrCode } from "./QrCode";
import "./extras.css";

export function ConnectPage() {
  const pay = useFlag("solana_pay");
  const bots = useFlag("bots");
  if (!pay && !bots) return <Navigate to="/" replace />;
  return <Connect pay={pay} bots={bots} />;
}

const appLink = () => `${window.location.origin}${import.meta.env.BASE_URL}play/`;

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    useUi.getState().say("Link copied");
  } catch {
    useUi.getState().say("Couldn't copy. Select the link and copy it by hand.", "bad");
  }
}

function PhoneCard() {
  const link = appLink();
  return (
    <Card title="Open on your phone">
      <Stack gap={4}>
        <p>Scan this with your phone's camera to open Safecrack there. Your tickets and play-USDC follow your wallet.</p>
        <QrCode text={link} label="QR code that opens Safecrack" />
        <p className="fine mono ex-link">{link}</p>
        <div className="ex-row">
          <Button size="sm" onClick={() => void copy(link)}>
            Copy link
          </Button>
        </div>
        <p className="fine">Buying a ticket straight from a wallet's QR scan is coming. For now the code opens the vault.</p>
      </Stack>
    </Card>
  );
}

function BotsSection() {
  const q = useBotsStatus();
  const s = q.data;
  return (
    <Section title="Chat bots" description="See the vault, the pot and the top players without leaving your group.">
      {!extrasBase() || (q.isFetched && !s && !q.isError) ? (
        <EmptyState icon="Info" title="Bots aren't on this server yet" compact>
          When they are, you can add Safecrack to Telegram and Discord from here.
        </EmptyState>
      ) : q.isError ? (
        <ErrorState title="Couldn't check the bots" onRetry={() => void q.refetch()}>
          Nothing changed for your tickets. Try again in a moment.
        </ErrorState>
      ) : !s ? (
        <SkeletonGroup label="Loading bots">
          <Skeleton h={72} />
        </SkeletonGroup>
      ) : (
        <Stack gap={4}>
          {!s.telegram.webhook && !s.discord.interactions && (
            <Notice tone="info">No bot is connected on this server yet, so there are share links only for now.</Notice>
          )}
          <List label="Bots">
            <ListRow
              title="Telegram"
              meta={s.telegram.webhook ? "Add the bot to a group, then send /subscribe to get each result." : "Not connected yet."}
              trailing={
                s.telegram.webhook && s.telegram.username ? (
                  <LinkButton size="sm" href={`https://t.me/${s.telegram.username}`} target="_blank" rel="noreferrer">
                    Open bot
                  </LinkButton>
                ) : (
                  <Badge tone={s.telegram.webhook ? "hit" : "neutral"} dot>
                    {s.telegram.webhook ? "Connected" : "Not set up"}
                  </Badge>
                )
              }
            />
            <ListRow
              title="Discord"
              meta={s.discord.interactions ? "Use /vault, /pot and /leaders in any server that has the bot." : "Not connected yet."}
              trailing={
                <Badge tone={s.discord.interactions ? "hit" : "neutral"} dot>
                  {s.discord.interactions ? "Connected" : "Not set up"}
                </Badge>
              }
            />
          </List>
        </Stack>
      )}
    </Section>
  );
}

function Connect({ pay, bots }: { pay: boolean; bots: boolean }) {
  return (
    <Page width={bots && pay ? "wide" : "narrow"}>
      <PageHeader title="Connect" description="Take Safecrack to your phone and to the chats where your friends are." />
      <div className={bots && pay ? "ex-connect" : undefined}>
        {bots && <BotsSection />}
        {pay && <PhoneCard />}
      </div>
    </Page>
  );
}
