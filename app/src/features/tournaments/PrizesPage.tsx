// /t/:tournament/prizes: who wins what, the Merkle root next to the chain's, your Claim panel,
// and "Verify my row": your points added up again in this browser with the shared scoring code.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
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
  Row,
  Section,
  Stack,
  Stat,
  StatGrid,
} from "../../components/ui";
import { explorer, money, short } from "../../lib/format";
import { useNow } from "../../state/clock";
import { useUi } from "../../state/ui";
import { until } from "../modes/api";
import {
  claimPrize,
  getMyScoring,
  getPrizes,
  getStandings,
  getTournament,
  isClaimOff,
  type ClaimDetails,
  type PrizesView,
  TournamentError,
  withSignIn,
} from "./api";
import { PrizeList } from "./Lists";
import { ordinal, prizeSplit, prizeText, verifyScoring, type Verdict } from "./logic";
import { Gate, ListSkeleton, signIn, StatusBadge, useAccount } from "./parts";

export function PrizesPage() {
  return (
    <Gate>
      <Prizes />
    </Gate>
  );
}

function Prizes() {
  const id = useParams().tournament ?? "";
  const now = useNow();
  const who = useAccount();
  const t = useQuery({ queryKey: ["tournament", id], queryFn: () => getTournament(id), retry: false, refetchInterval: 30_000 });
  const p = useQuery({ queryKey: ["tournament", id, "prizes"], queryFn: () => getPrizes(id), retry: false, refetchInterval: 30_000 });
  const top = useQuery({ queryKey: ["tournament", id, "top"], queryFn: () => getStandings(id), retry: false, staleTime: 15_000 });
  const tour = t.data?.tournament;
  const v = p.data;
  const notPosted = p.error instanceof TournamentError && (p.error.status === 404 || p.error.status === 409);
  const posted = !!v?.root;
  const myRow = top.data?.rows.find((r) => r.you) ?? top.data?.me ?? null;
  const pointsOnly = tour?.prizeTotal === "0";

  return (
    <Page width="wide">
      <PageHeader
        back={{ to: `/t/${id}`, label: tour?.title ?? "Tournament" }}
        title="Prizes"
        description={
          pointsOnly
            ? "This tournament is for points only. There is no cash prize to claim."
            : "The prizes sit in an on-chain escrow. Once the result is posted, each winner claims theirs, and anyone can check the root against the chain."
        }
        badge={tour && <StatusBadge status={tour.status} />}
      />

      {(p.isPending || t.isPending) && <ListSkeleton rows={4} />}
      {p.isError && !notPosted && <ErrorState title="Couldn't load the prizes" onRetry={() => void p.refetch()} />}

      {(notPosted || (v && !posted)) && (
        <Stack gap={6}>
          <EmptyState
            icon="Trophy"
            title="Prizes are not posted yet"
            action={
              <LinkButton to={`/t/${id}/standings`} variant="secondary">
                See the standings
              </LinkButton>
            }
          >
            The result is posted on chain after the last vault of the tournament settles. When it is, the winners, the root and a Claim
            button show up here.
          </EmptyState>
          {tour && tour.prizeTotal !== "0" && (
            <Section title="What the pot pays">
              <List label="Prize split">
                {prizeSplit(tour.prizeTotal, tour.prizeShares)
                  .filter((s) => s.amount !== "0")
                  .map((s) => (
                    <ListRow
                      key={s.place}
                      title={`${ordinal(s.place)} place`}
                      trailing={<span className="num">{money(Number(s.amount))}</span>}
                    />
                  ))}
              </List>
            </Section>
          )}
        </Stack>
      )}

      {v && posted && tour && (
        <div className="tn-layout">
          <Stack gap={6}>
            <Section title="Winners">
              {v.rows.length === 0 ? (
                <EmptyState title="Nobody qualified for a prize" compact>
                  A player needs {tour.rules.minRounds === 1 ? "one scored vault" : `${tour.rules.minRounds} scored vaults`} to be ranked
                  and paid.
                </EmptyState>
              ) : (
                <PrizeList rows={v.rows} />
              )}
            </Section>
            <Verify id={id} rules={tour.rules} rowPoints={myRow?.points ?? null} leaves={v.leaves.length} complete={v.leavesComplete} />
          </Stack>

          <Stack gap={5} className="tn-aside">
            <ClaimPanel id={id} v={v} signedIn={!!who.data} closed={!!v.claimDeadline && v.claimDeadline <= now} />
            <StatGrid>
              <Stat label="Pot" value={prizeText(v.total)} />
              <Stat
                label="Root check"
                value={
                  v.rootMatches === true ? (
                    <Badge tone="hit">Root matches the chain</Badge>
                  ) : v.rootMatches === false ? (
                    <Badge tone="danger">Root does not match</Badge>
                  ) : (
                    <Badge>Check pending</Badge>
                  )
                }
              />
              {v.claimDeadline && (
                <Stat label="Claim by" value={v.claimDeadline > now ? `${until(v.claimDeadline - now)} left` : "Claim window closed"} />
              )}
            </StatGrid>
            <List label="The root">
              <ListRow
                title="Merkle root"
                trailing={
                  <span className="mono" title={v.root ?? undefined}>
                    {short(v.root)}
                  </span>
                }
              />
              {v.rootSig && (
                <ListRow
                  title="Posted in"
                  trailing={
                    <a href={explorer(v.rootSig, "tx")} target="_blank" rel="noopener noreferrer">
                      <span className="mono">{short(v.rootSig)}</span>
                    </a>
                  }
                />
              )}
            </List>
          </Stack>
        </div>
      )}
    </Page>
  );
}

function ClaimPanel({ id, v, signedIn, closed }: { id: string; v: PrizesView; signedIn: boolean; closed: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  // Set when the Worker says it can't send claims yet (503): the leaf and proof, shown so ops can claim.
  const [off, setOff] = useState<Partial<ClaimDetails> | null>(null);
  const mine = v.mine;
  if (!mine) {
    return (
      <Card tone="sunken" title="Your prize">
        <Stack gap={3}>
          {signedIn ? <span>No prize in this tournament.</span> : <span>Sign in to see whether you won a prize.</span>}
          {!signedIn && (
            <Row gap={3}>
              <Button size="sm" onClick={() => void signIn().then(() => qc.invalidateQueries({ queryKey: ["tournament", id] }))}>
                Sign in
              </Button>
            </Row>
          )}
        </Stack>
      </Card>
    );
  }
  async function claim() {
    setBusy(true);
    setOff(null);
    try {
      const res = await withSignIn(() => claimPrize(id), signIn);
      useUi.getState().say(res.signature ? `Prize claimed. Transaction ${short(res.signature)}.` : "Prize claimed.");
      await qc.invalidateQueries({ queryKey: ["tournament", id, "prizes"] });
    } catch (e) {
      if (isClaimOff(e)) setOff(e.details ?? {});
      else useUi.getState().say(e instanceof Error ? e.message : "Couldn't claim. Try again.", "bad");
    } finally {
      setBusy(false);
    }
  }
  const proof = off?.proof ?? mine.proof;
  const index = off?.index ?? mine.index;
  return (
    <Card tone="sunken" title="Your prize">
      <Stack gap={4}>
        <Row gap={3} align="center">
          <span className="tn-points num">{money(Number(mine.amount))}</span>
          {mine.claimed ? <Badge tone="hit">Claimed</Badge> : <Badge>To claim</Badge>}
        </Row>
        {!mine.claimed && (
          <>
            <Button variant="primary" wide loading={busy} disabled={closed || !!off} onClick={() => void claim()}>
              Claim prize
            </Button>
            {!off && <span className="tn-fine">It goes to your play-USDC account.</span>}
          </>
        )}
        {off && (
          <Notice tone="signal" title="Automatic claiming isn't on yet">
            Your prize is safe on chain. Ops will send your claim for you, so you don't need to do anything. Your proof is below if you want
            to check it.
          </Notice>
        )}
        {off && (
          <List label="Your claim proof">
            <ListRow title="Prize number" trailing={<span className="num">{index}</span>} />
            {proof.map((h, i) => (
              <ListRow
                // biome-ignore lint/suspicious/noArrayIndexKey: proof hashes are positional
                key={i}
                title={`Proof step ${i + 1}`}
                trailing={
                  <span className="mono" title={h}>
                    {short(h)}
                  </span>
                }
              />
            ))}
          </List>
        )}
      </Stack>
    </Card>
  );
}

function Verify({
  id,
  rules,
  rowPoints,
  leaves,
  complete,
}: {
  id: string;
  rules: Parameters<typeof verifyScoring>[0];
  rowPoints: number | null;
  leaves: number;
  complete: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [error, setError] = useState("");
  async function run() {
    setBusy(true);
    setError("");
    try {
      const me = await withSignIn(() => getMyScoring(id), signIn);
      setVerdict(verifyScoring(rules, me, rowPoints));
    } catch (e) {
      setVerdict(null);
      setError(e instanceof Error ? e.message : "Couldn't load your scoring.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title="Verify"
      description={`Check your own row without trusting us. This adds up your best ticket in each vault with the public scoring rules, in this browser, and compares it with your standings row. ${
        complete
          ? `The ${leaves} prize leaves are public too, so anyone can rebuild the root.`
          : `${leaves} prize leaves are public. The rest belong to players who hide their profile, so the full list is not shown here.`
      }`}
    >
      <Stack gap={4}>
        <Row gap={3}>
          <Button loading={busy} onClick={() => void run()}>
            Verify my row
          </Button>
        </Row>
        {error && <Notice tone="danger">{error}</Notice>}
        {verdict && (
          <Notice tone={verdict.ok ? "hit" : "danger"} title={verdict.ok ? "It matches." : "It does not match."}>
            {verdict.ok ? (
              <>
                Your vaults add up to {verdict.computed} points here, and the standings say {verdict.row ?? verdict.reported}.
              </>
            ) : (
              <>
                Added up here: {verdict.computed} points. The server says {verdict.reported}
                {verdict.row !== null && `, your standings row says ${verdict.row}`}.
                {verdict.badRounds.length > 0 &&
                  ` ${verdict.badRounds.length} vault${verdict.badRounds.length === 1 ? "" : "s"} don't follow the rules.`}{" "}
                Tell a moderator before you claim.
              </>
            )}
          </Notice>
        )}
      </Stack>
    </Section>
  );
}
