import { Link, useParams, useSearchParams } from "react-router";
import { Chip } from "../../components/Chip";
import { Button, LinkButton, Row } from "../../components/ui";
import { Pins } from "../../components/Pins";
import { usdc } from "../../lib/format";
import { roundStatus } from "../../lib/game";
import { useGame } from "../../state/game";
import { useShare } from "../share/useShare";

/** A screen a later wave fills in: profiles, communities, tournaments, the developer portal. */
export function Placeholder({ title, what }: { title: string; what: string }) {
  const params = useParams();
  const name = Object.values(params)[0];
  return (
    <section className="page" aria-labelledby="ph-h">
      <header className="page-head">
        <h2 id="ph-h">
          {title}
          {name ? ` · ${name}` : ""}
        </h2>
        <p className="empty">{what} is coming soon.</p>
      </header>
      <p>
        <Link to="/">Back to the open vault</Link>
      </p>
    </section>
  );
}

/** /vault/:roundId: one vault's status, for links and shares. The full history page comes later. */
export function VaultRound() {
  const { s, now } = useGame();
  const id = Number(useParams().roundId);
  const [query] = useSearchParams();
  const tail = query.get("tail");
  const share = useShare();
  const r = [...s.taking, ...(s.running ? [s.running] : []), ...s.recent].find((x) => x.id === id);
  if (!r) return <Placeholder title={`Vault #${Number.isFinite(id) ? id : "?"}`} what="The page for older vaults" />;
  return (
    <section className="page" aria-labelledby="vr-h">
      <header className="page-head">
        <h2 id="vr-h">
          Vault #{r.id} <Chip status={roundStatus(r, s, now)} />
        </h2>
        <p>
          {r.tickets} tickets · pot <span className="num">{usdc(r.pot || r.stakes + s.pool.carry)}</span> play-USDC
        </p>
      </header>
      {r.result != null && r.state === 1 && <Pins picks={r.result} labels={s.pool.legs.map((l) => l.label)} />}
      {(tail || share.enabled) && (
        <Row>
          {tail && r.state === 0 && (
            <LinkButton variant="primary" to={`/tail?tail=${encodeURIComponent(tail)}`}>
              Tail this ticket
            </LinkButton>
          )}
          {share.enabled && <Button onClick={() => share.open({ kind: "vault_result", roundId: r.id })}>Share this vault</Button>}
        </Row>
      )}
      <p>
        <Link to="/">Back to the open vault</Link>
      </p>
    </section>
  );
}
