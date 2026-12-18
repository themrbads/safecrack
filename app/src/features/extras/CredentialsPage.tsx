// /me/credentials (flag `credentials`): turn an earned badge into a permanent, non-transferable
// token on Solana devnet. The player signs the exact claim text first; the server mints.
import { useState } from "react";
import { Navigate } from "react-router";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Grid,
  LinkButton,
  Notice,
  Page,
  PageHeader,
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
} from "../../components/ui";
import { useFlag } from "../../lib/flags";
import { explorer } from "../../lib/format";
import { queryClient } from "../../state/game";
import { useUi } from "../../state/ui";
import { useOwner } from "../../state/wallet";
import { signInAsPlayer } from "../progression/signin";
import { claimCredential, type CredentialItem, ExtrasError, extrasBase, getClaimMessage } from "./api";
import { useMyCredentials } from "./hooks";
import { shortMint, TIER_LABEL } from "./logic";
import { signText } from "./sign";
import "./extras.css";

export function CredentialsPage() {
  if (!useFlag("credentials")) return <Navigate to="/" replace />;
  return <Credentials />;
}

function Credentials() {
  const owner = useOwner();
  const q = useMyCredentials(owner);
  const [open, setOpen] = useState<CredentialItem | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const data = q.data;
  const signedOut = q.error instanceof ExtrasError && q.error.status === 401;

  async function signIn() {
    setSigningIn(true);
    try {
      await signInAsPlayer();
      await q.refetch();
    } catch {
      useUi.getState().say("Couldn't sign in. Nothing was charged.", "bad");
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <Page width="wide">
      <PageHeader
        title="Credentials"
        description="Keep a permanent badge for what you've earned. It lives on Solana devnet, can't be sold or moved, and costs you nothing."
      />
      {!extrasBase() || (q.isFetched && !data && !q.isError) ? (
        <EmptyState icon="Info" title="Credentials aren't on this server yet">
          When they are, the badges you earn can be kept on Solana from here.
        </EmptyState>
      ) : signedOut ? (
        <EmptyState
          icon="Info"
          title="Sign in to see your credentials"
          action={
            <Button variant="primary" loading={signingIn} onClick={() => void signIn()}>
              Sign in
            </Button>
          }
        >
          You sign one message with your wallet. It doesn't cost anything.
        </EmptyState>
      ) : q.isError ? (
        <ErrorState title="Couldn't load your credentials" onRetry={() => void q.refetch()}>
          Your badges are safe. Try again in a moment.
        </ErrorState>
      ) : !data ? (
        <SkeletonGroup label="Loading credentials">
          <Grid min={300}>
            {[0, 1, 2].map((i) => (
              <Card key={i}>
                <Stack gap={3}>
                  <Skeleton h={20} w="50%" />
                  <Skeleton h={16} />
                  <Skeleton h={44} w="40%" />
                </Stack>
              </Card>
            ))}
          </Grid>
        </SkeletonGroup>
      ) : data.items.length === 0 ? (
        <EmptyState icon="Check" title="No badges to keep yet" action={<LinkButton to="/">Play a vault</LinkButton>}>
          Badges come from playing: runs of good rounds, days played, sharp calls. Earn one and it shows up here.
        </EmptyState>
      ) : (
        <Stack gap={5}>
          {data.walletHidden && (
            <Notice tone="signal">
              Your wallet is hidden on Safecrack. A credential shows your wallet on Solana, so we'll ask you first.
            </Notice>
          )}
          <Grid min={300}>
            {data.items.map((c) => (
              <Card key={c.id} title={c.name} actions={<Badge tone="outline">{TIER_LABEL[c.tier]}</Badge>}>
                <Stack gap={4}>
                  <p>{c.description}</p>
                  {c.state === "minted" && c.mint ? (
                    <div className="ex-row">
                      <Badge tone="hit" dot>
                        On Solana
                      </Badge>
                      <LinkButton
                        variant="quiet"
                        size="sm"
                        href={explorer(c.mint)}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`View ${c.name} on Solana Explorer`}
                      >
                        {shortMint(c.mint)}
                      </LinkButton>
                    </div>
                  ) : (
                    <div className="ex-row">
                      <Button size="sm" onClick={() => setOpen(c)}>
                        {c.state === "failed" ? "Try again" : "Claim credential"}
                      </Button>
                      {c.state === "pending" && <span className="fine">A claim is already in progress.</span>}
                    </div>
                  )}
                </Stack>
              </Card>
            ))}
          </Grid>
        </Stack>
      )}
      {open && data && <ClaimSheet item={open} hidden={data.walletHidden} onClose={() => setOpen(null)} />}
    </Page>
  );
}

function ClaimSheet({ item, hidden, onClose }: { item: CredentialItem; hidden: boolean; onClose: () => void }) {
  const owner = useOwner();
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function claim() {
    setBusy(true);
    setError(null);
    try {
      const m = await getClaimMessage(item.id);
      if (!m) throw new ExtrasError("Credentials aren't available on this server", 404);
      const signature = await signText(m.message);
      await claimCredential({ achievement: item.id, issuedAt: m.issuedAt, signature, confirmHidden: hidden && ack });
      await queryClient.invalidateQueries({ queryKey: ["credentials", owner] });
      useUi.getState().say(`${item.name} is now on Solana`);
      onClose();
    } catch (e) {
      setError(
        e instanceof ExtrasError && e.status === 503
          ? "Credentials are paused for now. Try again later. Nothing was charged."
          : e instanceof ExtrasError && e.status === 429
            ? "Slow down a moment, then try again."
            : "Couldn't claim this credential. Nothing was charged. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Claim ${item.name}`}
      description="We create a badge on Solana devnet and send it to your wallet. You sign one message to say it's you."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={hidden && !ack} onClick={() => void claim()}>
            Sign and claim
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        <Notice tone="signal">Anyone can see which wallet holds this badge, and that it is for "{item.name}".</Notice>
        {hidden && (
          <Checkbox
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            label="My wallet is hidden on Safecrack. I choose to show it on Solana for this badge."
          />
        )}
        {error && <Notice tone="danger">{error}</Notice>}
      </Stack>
    </Sheet>
  );
}
