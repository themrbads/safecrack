# Live sockets drop (F17.5.04)

**How you know:** "Live updates" `degraded` in the status page, or the live-room DO request count falls while page views do not.

**What players see:** the vault page notices the closed socket, reconnects with a growing delay, and meanwhile polls `/game/state` every 4 s. After the socket returns it goes back to a 30 s poll. Nothing is lost: the pot and tickets come from the same data either way.

**First, in order**
1. A deploy or a Durable Object restart drops every socket at once; they reconnect on their own within a minute. Wait before acting.
2. Reconnect storms are limited: 30 connects per IP per minute (`realtime` routes). A flood of "Too many connects" means a client loop; check the app version.
3. The room itself failing: `GET /api/v1/vaults/<pool>/snapshot` should answer. If not, see [quota-exhausted.md](quota-exhausted.md) (DO request limit) before anything else.
4. Quota above 95% is reported as shed level 4, but app polling does not slow down on its own yet; if free limits are the cause, see [quota-exhausted.md](quota-exhausted.md).

**Confirm fixed:** the browser shows "Live" on the vault page; DO requests rise again.

**Proof:** `app/e2e/status.spec.ts` (socket closed, polling takes over, socket returns); realtime tests in `workers/platform/test/`.

**Who:** the orchestrator.
