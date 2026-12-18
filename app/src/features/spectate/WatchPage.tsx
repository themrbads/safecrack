// /watch/:target (a round address, or a pool address for its newest round) and
// /t/:tournament/live. Anyone can open these signed out: counts, the crowd's lean, the result
// reveal, comments and reactions. Everything on screen is an aggregate (ADR 0025): no wallet, no
// list of players. Live updates ride the VaultRoom socket; polling every 20 s is the fallback.
import { SPECTATE_LIMITS, type SpectateEmoji, type SpectateSnapshot, watchPath } from "@safecrack/shared/spectate";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Notice,
  Page,
  PageHeader,
  Section,
  Skeleton,
  SkeletonGroup,
  Stat,
  StatGrid,
  Stack,
} from "../../components/ui";
import { mmss, plural, usdc } from "../../lib/format";
import { useFlag } from "../../lib/flags";
import { useVaultRoom } from "../../lib/useVaultRoom";
import { chatOrigin, useSession } from "../chat/api";
import { RoomView } from "../chat/RoomView";
import { Calls, LEAN_RULE } from "./Calls";
import { fetchSnapshot, SpectateError } from "./api";
import { Reactions } from "./Reactions";
import { useCountdown } from "./useCountdown";
import "./spectate.css";

const STATUS: Record<SpectateSnapshot["round"]["status"], { label: string; tone: "signal" | "neutral" | "ink" | "outline" }> = {
  open: { label: "Open", tone: "signal" },
  locked: { label: "Locked", tone: "neutral" },
  settled: { label: "Settled", tone: "ink" },
  voided: { label: "Voided", tone: "outline" },
};

export function shareUrl(address: string): string {
  return `${location.origin}${import.meta.env.BASE_URL}play${watchPath(address)}`;
}

function Share({ address }: { address: string }) {
  const [note, setNote] = useState<string | null>(null);
  async function share() {
    const url = shareUrl(address);
    try {
      if (navigator.share) await navigator.share({ title: "Watch this vault on Safecrack", url });
      else {
        await navigator.clipboard.writeText(url);
        setNote("Link copied. It has no wallet or sign-in in it.");
      }
    } catch {
      setNote("Couldn't share. Copy the address from your browser instead.");
    }
  }
  return (
    <Stack gap={2}>
      <Button onClick={() => void share()}>Share this vault</Button>
      {note && <Notice tone="info">{note}</Notice>}
    </Stack>
  );
}

function Loading() {
  return (
    <SkeletonGroup label="Loading the vault">
      <Stack gap={4}>
        <Skeleton h={96} block />
        <Skeleton h={280} block />
      </Stack>
    </SkeletonGroup>
  );
}

/** The live block: state, countdown, counts, the five calls. Used by the vault page and the tournament page. */
export function RoundBlock({ snap, fetchedAt }: { snap: SpectateSnapshot; fetchedAt: number }) {
  const r = snap.round;
  const left = useCountdown(r.status === "open" ? r.lockTs : r.status === "locked" ? r.endTs : null, snap.serverTime, fetchedAt);
  const st = STATUS[r.status];
  return (
    <Stack gap={5}>
      <Card
        titleLevel={2}
        title={
          <>
            Vault {r.roundId !== null ? `#${r.roundId}` : ""}{" "}
            <Badge tone={st.tone} dot={r.status === "open"}>
              {st.label}
            </Badge>
          </>
        }
      >
        <StatGrid>
          <Stat label="Pot" value={`${usdc(Number(r.pot))}`} hint="play-USDC" />
          <Stat label="Tickets in" value={r.tickets.toLocaleString()} />
          <Stat label="Players" value={r.players.toLocaleString()} hint="Hidden players count too" />
          {left !== null && <Stat label={r.status === "open" ? "Locks in" : "Result in"} value={mmss(left)} />}
          {r.status === "settled" && (
            <Stat
              label="Winners"
              value={r.winners === null ? "–" : r.winners.toLocaleString()}
              hint={r.winners === 0 ? "The pot rolls over" : undefined}
            />
          )}
        </StatGrid>
      </Card>
      <Section title="The five calls" description="Each call is YES or NO.">
        {!r.leanShown && r.status !== "settled" && <Notice tone="info">{LEAN_RULE}</Notice>}
        <Calls round={r} />
      </Section>
      {snap.recent.length > 0 && (
        <Section title="Recent vaults">
          <Stack gap={2}>
            {snap.recent.map((x) => (
              <Card key={x.address} to={watchPath(x.address)} title={`Vault ${x.roundId !== null ? `#${x.roundId}` : ""}`}>
                <p className="fine">
                  {x.status === "voided" ? "Voided" : x.winners ? plural(x.winners, "winning ticket") : "No winner, the pot rolled over"}
                  {" · "}pot {usdc(Number(x.pot))} play-USDC
                </p>
              </Card>
            ))}
          </Stack>
        </Section>
      )}
    </Stack>
  );
}

/** Reactions + comments for one chat room, for people who may not be signed in. */
export function Crowd({ room }: { room: string }) {
  const chat = useFlag("chat");
  const session = useSession();
  const [counts, setCounts] = useState<Partial<Record<SpectateEmoji, number>>>({});
  const sender = useRef<((emoji: string) => boolean) | null>(null);
  const onReactions = useCallback((c: Record<string, number>) => setCounts(c as Partial<Record<SpectateEmoji, number>>), []);
  // Counts belong to one 5 s window: clear them when the next one does not arrive.
  useEffect(() => {
    if (!Object.keys(counts).length) return;
    const id = setTimeout(() => setCounts({}), SPECTATE_LIMITS.reactionWindowMs * 2);
    return () => clearTimeout(id);
  }, [counts]);
  if (!chat || chatOrigin === null) return <Notice tone="info">Comments and reactions are off right now.</Notice>;
  return (
    <Stack gap={4}>
      <Reactions counts={counts} canReact={!!session.data} onReact={(e) => sender.current?.(e) ?? false} />
      <div className="sp-chat">
        <RoomView roomId={room} title="Comments" compact spectator={{ onReactions, sender }} signInText="Sign in to comment." />
      </div>
    </Stack>
  );
}

export function WatchPage() {
  const on = useFlag("spectator");
  const target = useParams().target ?? "";
  const realtime = useFlag("realtime_vaults");
  const fetchedAt = useRef(Date.now());
  const q = useQuery({
    queryKey: ["spectate", target],
    queryFn: async () => {
      const s = await fetchSnapshot(target);
      fetchedAt.current = Date.now();
      return s;
    },
    enabled: on && !!target,
    refetchInterval: SPECTATE_LIMITS.pollMs,
    retry: (n, e) => !(e instanceof SpectateError && e.status === 404) && n < 2,
  });
  // A live event means the numbers moved: ask for a fresh snapshot (the Worker caches it for everyone).
  const snap = q.data;
  const room = useVaultRoom(realtime && chatOrigin && snap ? snap.round.pool : null, { apiOrigin: chatOrigin ?? "" });
  const lastSeen = useRef<unknown>(null);
  const refetch = q.refetch;
  useEffect(() => {
    if (room.lastEvent && room.lastEvent !== lastSeen.current) {
      lastSeen.current = room.lastEvent;
      void refetch();
    }
  }, [room.lastEvent, refetch]);

  if (!on)
    return (
      <Page>
        <PageHeader title="Watch a vault" />
        <EmptyState title="Not available">Watching vaults without an account isn't turned on yet.</EmptyState>
      </Page>
    );
  const missing = q.error instanceof SpectateError && q.error.status === 404;
  return (
    <Page width="wide">
      <PageHeader
        title="Watch a vault"
        description="Follow the pot, the crowd and the result as they happen. You don't need an account."
        back={{ to: "/live", label: "All vaults" }}
        badge={
          snap && room.status === "live" ? (
            <Badge tone="signal" dot>
              Live
            </Badge>
          ) : undefined
        }
      />
      {q.isPending && q.fetchStatus !== "idle" ? (
        <Loading />
      ) : missing ? (
        <EmptyState title="Vault not found">This link doesn't match a vault. It may be mistyped.</EmptyState>
      ) : q.isError && !snap ? (
        <ErrorState title="Couldn't load this vault" onRetry={() => void q.refetch()}>
          Nothing is wrong with your account. Try again in a moment.
        </ErrorState>
      ) : snap ? (
        <div className="sp-layout">
          <RoundBlock snap={snap} fetchedAt={fetchedAt.current} />
          <aside className="sp-aside" aria-label="Crowd">
            <Share address={snap.round.address} />
            <Crowd room={snap.chatRoom} />
            {q.isError && <Notice tone="signal">Live numbers are behind. Showing the last ones we had.</Notice>}
          </aside>
        </div>
      ) : null}
    </Page>
  );
}
