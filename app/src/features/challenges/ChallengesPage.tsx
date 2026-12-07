// /challenges: your duels (sent and received) and the challenge leaderboard. Behind the `head_to_head` flag.
import { challengePath } from "@safecrack/shared/challenges";
import { useState } from "react";
import {
  Badge,
  EmptyState,
  ErrorState,
  LinkButton,
  List,
  ListRow,
  Page,
  PageHeader,
  Section,
  Skeleton,
  SkeletonGroup,
  Stack,
  TabPanel,
  Tabs,
} from "../../components/ui";
import { plural } from "../../lib/format";
import { type BoardRow, type ChallengeView, useBoard, useMine } from "./api";
import { Gate } from "./Gate";
import { sideName, StatusBadge, stakeText, Who } from "./parts";
import "./challenges.css";

export function ChallengesPage() {
  return (
    <Gate title="Head to head" needSession={false}>
      {(me) => <Body signedIn={!!me} />}
    </Gate>
  );
}

function Body({ signedIn }: { signedIn: boolean }) {
  // The account loads after the first paint, so the default follows it until the person picks a tab.
  const [picked, setTab] = useState<string | null>(null);
  const tab = picked ?? (signedIn ? "mine" : "board");
  return (
    <Page>
      <PageHeader
        title="Head to head"
        description="Pick someone, put the same stake on the same vault, and the better ticket takes both stakes."
        actions={
          <LinkButton to="/challenges/new" variant="primary">
            New challenge
          </LinkButton>
        }
      />
      <Tabs
        label="Duels"
        idBase="duels"
        value={tab}
        onChange={setTab}
        items={[
          { id: "mine", label: "My duels" },
          { id: "board", label: "Leaderboard" },
        ]}
      />
      <TabPanel idBase="duels" id="mine" value={tab}>
        {signedIn ? (
          <Mine />
        ) : (
          <EmptyState level={2} icon="You" title="Sign in to see your duels" action={<LinkButton to="/you">Open You</LinkButton>} />
        )}
      </TabPanel>
      <TabPanel idBase="duels" id="board" value={tab}>
        <Board />
      </TabPanel>
    </Page>
  );
}

const waiting = (c: ChallengeView) => c.you.canAccept || c.you.canLink || c.you.canSettle;

function Mine() {
  const q = useMine(true);
  if (q.isPending)
    return (
      <SkeletonGroup label="Loading your duels">
        <Skeleton h={64} block />
        <Skeleton h={64} block />
      </SkeletonGroup>
    );
  if (q.isError) return <ErrorState level={2} onRetry={() => void q.refetch()} />;
  const items = q.data.items;
  if (!items.length)
    return (
      <EmptyState
        level={2}
        icon="Live"
        title="No duels yet"
        action={
          <LinkButton to="/challenges/new" variant="primary">
            Challenge someone
          </LinkButton>
        }
      >
        Start one, or open a link a friend sent you.
      </EmptyState>
    );
  const todo = items.filter(waiting);
  const rest = items.filter((c) => !waiting(c));
  return (
    <Stack gap={6}>
      {todo.length > 0 && <Group title={`Needs you · ${todo.length}`} items={todo} />}
      {rest.length > 0 && <Group title="All duels" items={rest} />}
    </Stack>
  );
}

function Group({ title, items }: { title: string; items: ChallengeView[] }) {
  return (
    <Section title={title}>
      <List label={title}>
        {items.map((c) => (
          <ListRow
            key={c.id}
            to={challengePath(c.id)}
            title={
              <>
                {sideName(c.challenger)} vs {sideName(c.opponent)}
              </>
            }
            meta={`${stakeText(c.stake)} each${c.message ? ` · “${c.message}”` : ""}`}
            trailing={<StatusBadge status={c.status} />}
          />
        ))}
      </List>
    </Section>
  );
}

function Board() {
  const q = useBoard();
  if (q.isPending)
    return (
      <SkeletonGroup label="Loading the leaderboard">
        <Skeleton h={48} block />
        <Skeleton h={48} block />
        <Skeleton h={48} block />
      </SkeletonGroup>
    );
  if (q.isError) return <ErrorState level={2} onRetry={() => void q.refetch()} />;
  if (!q.data.length)
    return (
      <EmptyState level={2} icon="Insights" title="Nobody is ranked yet">
        A rank needs 5 settled duels in the last 30 days. Refunded duels don't count.
      </EmptyState>
    );
  return (
    <>
      <p className="duel-hint">Last 30 days, at least 5 settled duels. Players who hide from boards aren't listed.</p>
      <table className="duel-table">
        <caption className="visually-hidden">Duel leaderboard</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Player</th>
            <th scope="col" className="num">
              Record
            </th>
            <th scope="col" className="num">
              Win rate
            </th>
            <th scope="col" className="num">
              Won
            </th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((r: BoardRow) => (
            <tr key={r.rank}>
              <td className="num">{r.rank}</td>
              <td>
                <Who card={r.card} size={32} />
              </td>
              <td className="num">
                {r.wins}–{r.settled - r.wins} <span className="duel-hint">{plural(r.settled, "duel")}</span>
              </td>
              <td className="num">{Math.round(r.winRate * 100)}%</td>
              <td className="num">
                <Badge tone="hit">{stakeText(r.won)}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
