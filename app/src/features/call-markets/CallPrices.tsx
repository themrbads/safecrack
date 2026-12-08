// Live call prices (ADR 0038, flag `call_markets`): every call of a featured vault trades on the
// PREDICT pm-AMM. The price is the crowd's chance of YES; buying YES or NO here is separate from
// the ticket and pays 1 play-USDC per token when the call comes your way. The ticket is the
// parlay; these are the single legs, priced live.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import deployment from "../../../../deployments/devnet.json";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Grid,
  List,
  ListRow,
  Meter,
  Notice,
  Row,
  Section,
  Select,
  Sheet,
  Skeleton,
  SkeletonGroup,
  Stack,
} from "../../components/ui";
import { track } from "../../lib/analytics";
import { useFlag } from "../../lib/flags";
import { mmss, money, usdc } from "../../lib/format";
import type { GameState } from "../../lib/types";
import { useUi } from "../../state/ui";
import { activeSigner, useOwner } from "../../state/wallet";
import { buy, type CallMarketView, claim, loadCallMarkets } from "./client";
import { marketState, minOut, priceLabel, quoteBuy } from "./pmamm";

const AMOUNTS = [1, 2, 5, 10];

/** The vaults whose call prices may exist: the ones taking tickets, the running one, the last few settled. */
export const vaultsToRead = (s: Pick<GameState, "taking" | "running" | "recent">) => [
  ...s.taking.map((r) => r.id),
  ...(s.running ? [s.running.id] : []),
  ...s.recent.slice(0, 4).map((r) => r.id),
];

/** Open prices of the soonest-ending vault that has any, and the settled positions you can claim. */
export function splitViews(views: CallMarketView[], now: number) {
  const open = views.filter((v) => !v.m.resolved && v.m.endTs > now);
  const first = open.reduce<number | null>((min, v) => (min === null || v.m.endTs < min ? v.m.endTs : min), null);
  const featured = open.filter((v) => v.m.endTs === first).sort((a, b) => a.leg - b.leg);
  const won = (v: CallMarketView) => (v.m.winningSide === 1 ? v.yes : v.m.winningSide === 2 ? v.no : 0);
  const claimable = views.filter((v) => v.m.resolved && won(v) > 0);
  const waiting = views.filter((v) => !v.m.resolved && v.m.endTs <= now && v.yes + v.no > 0);
  return { featured, claimable, waiting, won };
}

export function CallPrices({ s, now }: { s: GameState; now: number }) {
  const on = useFlag("call_markets");
  const owner = useOwner();
  const main = s.pool.address === deployment.cryptoPool.address;
  const ids = vaultsToRead(s);
  const q = useQuery({
    queryKey: ["call-markets", ids.join(","), owner],
    queryFn: () => loadCallMarkets(deployment.cryptoPool.poolId, ids, owner),
    enabled: on && main,
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
  const [trade, setTrade] = useState<{ v: CallMarketView; side: "yes" | "no" } | null>(null);
  if (!on || !main) return null;

  const labels = s.pool.legs.map((l) => l.label);
  const { featured, claimable, waiting, won } = splitViews(q.data ?? [], now);
  const roundId = featured[0]?.roundId;

  return (
    <Section
      title="Live call prices"
      description="Each call of this vault also trades on its own, on the PREDICT pm-AMM. The price is the crowd's chance of YES: use it to build your ticket, or buy a single call."
    >
      {q.isPending && (
        <SkeletonGroup label="Loading call prices">
          <Grid min={300}>
            {[0, 1, 2, 3, 4].map((i) => (
              <Card key={i}>
                <Skeleton w={140} h={20} />
                <Skeleton h={44} block />
                <Skeleton h={44} block />
              </Card>
            ))}
          </Grid>
        </SkeletonGroup>
      )}
      {q.isError && (
        <ErrorState title="Couldn't load the call prices" onRetry={() => void q.refetch()}>
          Check your connection and try again. Your tickets and play-USDC are safe.
        </ErrorState>
      )}
      {q.isSuccess && featured.length === 0 && (
        <EmptyState title="No call prices open right now">
          Prices open for one vault each hour and close when it settles. Check back soon.
        </EmptyState>
      )}
      {featured.length > 0 && (
        <Stack gap={4}>
          <Row split align="baseline">
            <span className="label">
              Vault {roundId} · settles in {mmss((featured[0]?.m.endTs ?? now) - now)}
            </span>
            <span className="label">You have {money(s.me?.usdc ?? 0)}</span>
          </Row>
          <Grid min={300}>
            {featured.map((v) => (
              <CallCard
                key={v.address}
                v={v}
                label={labels[v.leg] ?? `Call ${v.leg + 1}`}
                now={now}
                onTrade={(side) => setTrade({ v, side })}
              />
            ))}
          </Grid>
        </Stack>
      )}
      {(claimable.length > 0 || waiting.length > 0) && (
        <List label="Your settled calls">
          {claimable.map((v) => (
            <ClaimRow key={v.address} v={v} label={labels[v.leg] ?? `Call ${v.leg + 1}`} amount={won(v)} />
          ))}
          {waiting.map((v) => (
            <ListRow
              key={v.address}
              title={`Vault ${v.roundId} · ${labels[v.leg] ?? `Call ${v.leg + 1}`}`}
              meta="Waiting for the vault to settle"
              trailing={<Badge tone="neutral">Settling</Badge>}
            />
          ))}
        </List>
      )}
      {trade && (
        <TradeSheet
          v={trade.v}
          side={trade.side}
          label={labels[trade.v.leg] ?? `Call ${trade.v.leg + 1}`}
          now={now}
          balance={s.me?.usdc ?? null}
          onClose={() => setTrade(null)}
        />
      )}
    </Section>
  );
}

function CallCard({ v, label, now, onTrade }: { v: CallMarketView; label: string; now: number; onTrade: (side: "yes" | "no") => void }) {
  const st = marketState(v.m, now);
  const pct = Math.round(st.price * 100);
  return (
    <Card title={`${v.leg + 1}. ${label}`} actions={<Badge tone="outline">{priceLabel(st)}</Badge>}>
      <Stack gap={3}>
        <Meter label="Chance of YES" value={pct} max={100} text={`${pct}%`} />
        {(v.yes > 0 || v.no > 0) && (
          <p className="fine">
            You hold {v.yes > 0 ? `${usdc(v.yes)} YES` : ""}
            {v.yes > 0 && v.no > 0 ? " and " : ""}
            {v.no > 0 ? `${usdc(v.no)} NO` : ""}
          </p>
        )}
        <Row gap={2}>
          <Button size="sm" onClick={() => onTrade("yes")} disabled={st.expired}>
            Buy YES
          </Button>
          <Button size="sm" onClick={() => onTrade("no")} disabled={st.expired}>
            Buy NO
          </Button>
        </Row>
      </Stack>
    </Card>
  );
}

function TradeSheet({
  v,
  side,
  label,
  now,
  balance,
  onClose,
}: {
  v: CallMarketView;
  side: "yes" | "no";
  label: string;
  now: number;
  balance: number | null;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const raw = amount * 1e6;
  const out = quoteBuy(marketState(v.m, now), side, raw);
  const SIDE = side.toUpperCase();
  const short = balance !== null && balance < raw;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await buy(activeSigner(), v, side, raw, minOut(out));
      track("call_trade", { side, amount, round: v.roundId, call: v.leg });
      useUi.getState().say(`Bought ${usdc(out)} ${SIDE} on call ${v.leg + 1}.`);
      void qc.invalidateQueries({ queryKey: ["call-markets"] });
      onClose();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Buy ${SIDE}: ${label}`}
      description={`Each ${SIDE} pays 1 play-USDC if the call comes ${SIDE} when vault ${v.roundId} settles, and nothing if not.`}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={out <= 0 || short} onClick={() => void send()}>
            Buy {SIDE} for {money(raw)}
          </Button>
        </>
      }
    >
      <Stack gap={4}>
        <Field label="Amount" hint="play-USDC from the same balance as your tickets">
          {(p) => (
            <Select {...p} value={String(amount)} onChange={(e) => setAmount(Number(e.target.value))}>
              {AMOUNTS.map((a) => (
                <option key={a} value={a}>
                  {money(a * 1e6)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <p>
          You get about <strong className="num">{usdc(out)}</strong> {SIDE}. Price includes the 2% pm-AMM fee; the trade stops if the price
          moves more than 1%.
        </p>
        {short && <Notice tone="signal">You don't have enough play-USDC. Get more from the vault page.</Notice>}
        {error && <Notice tone="danger">{error}</Notice>}
      </Stack>
    </Sheet>
  );
}

function ClaimRow({ v, label, amount }: { v: CallMarketView; label: string; amount: number }) {
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  async function go() {
    setBusy(true);
    try {
      await claim(activeSigner(), v);
      track("call_claim", { round: v.roundId, call: v.leg });
      useUi.getState().say(`Claimed ${money(amount)}.`);
      void qc.invalidateQueries({ queryKey: ["call-markets"] });
    } catch (e) {
      useUi.getState().say(friendly(e), "bad");
    } finally {
      setBusy(false);
    }
  }
  return (
    <ListRow
      title={`Vault ${v.roundId} · ${label}`}
      meta={`Came ${v.m.winningSide === 1 ? "YES" : "NO"}. You can claim ${money(amount)}.`}
      trailing={
        <Button size="sm" loading={busy} onClick={() => void go()}>
          Claim
        </Button>
      }
    />
  );
}

/** Plain words for a failed send; never raw program errors. */
export function friendly(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/devnet SOL/.test(m)) return m;
  if (/rejected|cancel|denied/i.test(m) && !/network/.test(m)) return "You cancelled in your wallet. Nothing was sent.";
  if (/6007|slippage|Slippage/.test(m)) return "The price moved before your buy landed. Nothing was sent. Try again.";
  if (/rate|Too many/i.test(m)) return "Too many trades in a minute. Wait a moment and try again.";
  return "Couldn't send your trade. You weren't charged. Try again.";
}
