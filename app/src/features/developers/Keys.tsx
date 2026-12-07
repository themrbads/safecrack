import { useRef, useState } from "react";
import { Link } from "react-router";
import {
  Badge,
  Button,
  Card,
  CodeBlock,
  Checkbox,
  EmptyState,
  ErrorState,
  Field,
  Grid,
  Input,
  List,
  ListRow,
  Modal,
  Notice,
  Row,
  Section,
  Select,
  Skeleton,
  SkeletonGroup,
  Stack,
  StatGrid,
  Stat,
} from "../../components/ui";
import {
  type ApiKey,
  type CreatedKey,
  DevError,
  failure,
  type KeyKind,
  useCreateKey,
  useDeveloper,
  useKeys,
  useRegister,
  useRevokeKey,
  useRotateKey,
} from "./api";
import { getRegisterToken, humanCheckOn } from "./humanCheck";
import { getTheme } from "../../lib/theme";

const when = (secs: number | null) =>
  secs ? new Date(secs * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "never";

const MAX_KEYS = 3;
const TIERS = ["sandbox", "free", "partner"] as const;
const inUse = (keys: ApiKey[], kind: KeyKind) => keys.filter((k) => k.kind === kind && !k.revokedAt).length;
const tierOf = (keys: ApiKey[]) => {
  const live = keys.filter((k) => !k.revokedAt).map((k) => TIERS.indexOf(k.tier));
  return live.length ? TIERS[Math.max(...live)] : "none";
};

/** Keys: register once, make test and live keys, rotate, revoke. A key is shown once, in a dialog. */
export function Keys({ wallet }: { wallet: string | null }) {
  const me = useDeveloper(wallet !== null);
  const keys = useKeys(!!me.data);
  const [shown, setShown] = useState<CreatedKey | null>(null);

  if (wallet === null)
    return (
      <EmptyState icon="You" title="Sign in to make keys">
        Keys belong to your Safecrack account. Sign in with your wallet on the <Link to="/you">You page</Link>, then come back.
      </EmptyState>
    );
  if (me.isPending)
    return (
      <SkeletonGroup label="Loading your developer account">
        <Skeleton h={24} w="40%" />
        <Skeleton h={96} block />
      </SkeletonGroup>
    );
  if (me.isError) return <Problem error={me.error} retry={() => me.refetch()} />;
  if (me.data === null) return <Register />;

  return (
    <Stack gap={6}>
      <Section
        title="API keys"
        description={`Signed in as ${me.data.name}. Test keys answer from sample data. Live keys read the real thing.`}
        actions={me.data.status === "active" ? <MakeKey onMade={setShown} /> : undefined}
      >
        {me.data.status === "suspended" && (
          <Notice tone="danger" title="This account is paused.">
            Keys stop working while it is paused. Ask the Safecrack team in the help channel.
          </Notice>
        )}
        {keys.isPending ? (
          <SkeletonGroup label="Loading keys">
            <Skeleton h={64} block />
            <Skeleton h={64} block />
          </SkeletonGroup>
        ) : keys.isError ? (
          <Problem error={keys.error} retry={() => keys.refetch()} />
        ) : keys.data.length === 0 ? (
          <EmptyState icon="Info" title="No keys yet">
            Make a test key first. It costs nothing and cannot read live data.
          </EmptyState>
        ) : (
          <Stack gap={5}>
            <StatGrid>
              <Stat label="Test keys" value={`${inUse(keys.data, "test")} of ${MAX_KEYS}`} />
              <Stat label="Live keys" value={`${inUse(keys.data, "live")} of ${MAX_KEYS}`} />
              <Stat label="Tier" value={tierOf(keys.data)} hint="The highest tier among your keys" />
            </StatGrid>
            <List label="Your keys">
              {keys.data.map((k) => (
                <KeyRow key={k.id} k={k} onNew={setShown} />
              ))}
            </List>
          </Stack>
        )}
      </Section>
      <Reveal made={shown} onClose={() => setShown(null)} />
    </Stack>
  );
}

function Problem({ error, retry }: { error: unknown; retry: () => void }) {
  const e = error instanceof DevError ? error : null;
  if (e?.status === 401)
    return (
      <EmptyState icon="You" title="Your session ended">
        Sign in again on the <Link to="/you">You page</Link>.
      </EmptyState>
    );
  if (e?.status === 404)
    return (
      <EmptyState icon="Info" title="Keys are not open yet">
        The developer API is still being switched on. The docs, limits and widget builder work now.
      </EmptyState>
    );
  return (
    <ErrorState title={e?.status === 429 ? "Slow down a moment" : "Couldn't load your account"} onRetry={retry}>
      {failure(error)}
    </ErrorState>
  );
}

function Register() {
  const [name, setName] = useState("");
  const [agree, setAgree] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const slot = useRef<HTMLDivElement>(null);
  const reg = useRegister();
  const bad = name.trim().length > 0 && name.trim().length < 2;
  const busy = checking || reg.isPending;

  const submit = async () => {
    setCheckError(null);
    let turnstileToken: string | undefined;
    if (humanCheckOn() && slot.current) {
      setChecking(true);
      try {
        turnstileToken = await getRegisterToken(slot.current, getTheme());
      } catch (e) {
        setCheckError(e instanceof Error ? e.message : failure(e));
        return;
      } finally {
        setChecking(false);
      }
    }
    reg.mutate({ name: name.trim(), turnstileToken });
  };

  return (
    <Grid min={320} gap={5}>
      <Card title="Become a developer" titleLevel={2}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!bad && name.trim() && agree && !busy) void submit();
          }}
        >
          <Stack gap={4}>
            <p>Registering is free. Tell us what to call you, and you can make keys right away.</p>
            <Field label="Name or project" required error={bad ? "At least 2 characters." : undefined}>
              {(p) => <Input {...p} value={name} maxLength={60} autoComplete="off" onChange={(e) => setName(e.target.value)} />}
            </Field>
            <Checkbox
              checked={agree}
              onChange={(e) => setAgree(e.target.checked)}
              label="I will use the data as the limits page describes, and keep my keys on a server."
            />
            {/* Cloudflare draws here only if it needs a tap to be sure you are a person. */}
            <div ref={slot} />
            {(checkError || reg.isError) && (
              <Notice tone="danger">
                {checkError ??
                  (reg.error instanceof DevError && reg.error.status === 404 ? "Registration is not open yet." : failure(reg.error))}
              </Notice>
            )}
            <Row>
              <Button type="submit" variant="primary" loading={busy} disabled={!name.trim() || bad || !agree}>
                Register
              </Button>
            </Row>
          </Stack>
        </form>
      </Card>
      <Card title="What you get" titleLevel={2} tone="sunken">
        <Stack gap={3}>
          <p>A test key right away. It answers from sample data, so you can build without using any of your quota.</p>
          <p>Up to 3 test keys and 3 live keys. A key is shown once, so copy it when you make it.</p>
          <p>Safecrack checks that a person is registering, so there may be a quick tap to confirm.</p>
        </Stack>
      </Card>
    </Grid>
  );
}

function MakeKey({ onMade }: { onMade: (k: CreatedKey) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<KeyKind>("test");
  const create = useCreateKey();
  const close = () => {
    setOpen(false);
    create.reset();
  };
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        Make a key
      </Button>
      <Modal
        open={open}
        onClose={close}
        title="Make a key"
        footer={
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={!name.trim()}
            onClick={() =>
              create.mutate(
                { name: name.trim(), kind },
                {
                  onSuccess: (made) => {
                    onMade(made);
                    setName("");
                    close();
                  },
                },
              )
            }
          >
            Make key
          </Button>
        }
      >
        <Stack gap={4}>
          <Field label="What is it for?" hint="Only you see this, like “Discord bot”.">
            {(p) => <Input {...p} value={name} maxLength={40} autoComplete="off" onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Kind">
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as KeyKind)}>
                <option value="test">Test: sample data, small limit</option>
                <option value="live">Live: real data, free limit</option>
              </Select>
            )}
          </Field>
          {create.isError && <Notice tone="danger">{failure(create.error)}</Notice>}
        </Stack>
      </Modal>
    </>
  );
}

function KeyRow({ k, onNew }: { k: ApiKey; onNew: (c: CreatedKey) => void }) {
  const [ask, setAsk] = useState<"rotate" | "revoke" | null>(null);
  const rotate = useRotateKey();
  const revoke = useRevokeKey();
  const ended = k.revokedAt !== null && k.revokedAt * 1000 <= Date.now();
  const ending = k.revokedAt !== null && !ended;
  const busy = rotate.isPending || revoke.isPending;
  const err = rotate.error ?? revoke.error;
  return (
    <>
      <ListRow
        title={
          <>
            {k.name} <Badge>{k.kind}</Badge>
            {ending && <Badge tone="signal">ends {when(k.revokedAt)}</Badge>}
            {ended && <Badge>revoked</Badge>}
          </>
        }
        meta={
          <>
            <span className="dev-key">{k.prefix}…</span> · made {when(k.createdAt)} · last used {when(k.lastUsedAt)}
            {err ? ` · ${failure(err)}` : ""}
          </>
        }
        trailing={
          !ended && (
            <Row gap={2}>
              <Button size="sm" onClick={() => setAsk("rotate")} disabled={busy || ending}>
                Rotate
              </Button>
              <Button size="sm" variant="danger" onClick={() => setAsk("revoke")} disabled={busy}>
                Revoke
              </Button>
            </Row>
          )
        }
      />
      <Modal
        open={ask === "rotate"}
        onClose={() => setAsk(null)}
        title="Rotate this key?"
        description="You get a new key now. The old one keeps working for 24 hours so you can switch over."
        footer={
          <Button
            variant="primary"
            loading={rotate.isPending}
            onClick={() =>
              rotate.mutate(
                { id: k.id, graceHours: 24 },
                {
                  onSuccess: (made) => {
                    setAsk(null);
                    onNew(made);
                  },
                },
              )
            }
          >
            Rotate
          </Button>
        }
      />
      <Modal
        open={ask === "revoke"}
        onClose={() => setAsk(null)}
        title="Revoke this key?"
        description="It stops working within 30 seconds. This cannot be undone."
        footer={
          <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(k.id, { onSuccess: () => setAsk(null) })}>
            Revoke key
          </Button>
        }
      />
    </>
  );
}

/** The whole key, once. Closing it means it is gone for good. */
function Reveal({ made, onClose }: { made: CreatedKey | null; onClose: () => void }) {
  return (
    <Modal
      open={made !== null}
      onClose={onClose}
      title="Copy your key now"
      description="This is the only time it is shown. Safecrack keeps a fingerprint, not the key, so it cannot be looked up later."
      footer={
        <Button variant="primary" onClick={onClose}>
          I have saved it
        </Button>
      }
    >
      {made && <CodeBlock label={`${made.apiKey.name} (${made.apiKey.kind})`} code={made.key} />}
    </Modal>
  );
}
