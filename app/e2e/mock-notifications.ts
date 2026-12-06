// A fake account server for the notifications e2e: the same routes and bodies as
// workers/platform/src/routes/notifications.ts, answered in the browser by Playwright, plus a
// stubbed push service: the endpoint the browser "subscribes" to, which records what the Worker
// would send. The fake keeps the JSON in the clear: encryption is covered by
// workers/platform/test/webpush.test.ts, delivery by workers/platform/test/push-sender.test.ts.

import type { Page, Route } from "@playwright/test";

export interface Item {
  id: number;
  kind: string;
  title: string;
  body: string;
  url: string;
  count: number;
  actor: string | null;
  createdAt: number;
  updatedAt: number;
  read: boolean;
}

const KINDS = [
  { kind: "result_ready", section: "game", defaults: { inapp: true, push: true, email: false }, inappOptional: false, urgent: true },
  { kind: "new_vault", section: "game", defaults: { inapp: true, push: false, email: false }, inappOptional: true, urgent: false },
  { kind: "new_follower", section: "social", defaults: { inapp: true, push: false, email: false }, inappOptional: true, urgent: false },
  { kind: "dm", section: "chat", defaults: { inapp: true, push: true, email: false }, inappOptional: false, urgent: true },
];

export class MockNotifications {
  items: Item[];
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } } | null = null;
  /** Bodies the stub push service received. */
  pushes: unknown[] = [];
  puts: unknown[] = [];
  overrides: { kind: string; channel: string; enabled: boolean }[] = [];
  /** The stubbed push service address; a push to any other address is a test bug. */
  readonly endpoint = "https://push.stub.test/push/device-1";

  constructor(seed = 2) {
    const now = Math.floor(Date.now() / 1000);
    this.items = Array.from({ length: seed }, (_, i) => ({
      id: i + 1,
      kind: "new_follower",
      title: `New follower ${i + 1}`,
      body: "Someone started following you",
      url: "/you",
      count: 1,
      actor: null,
      createdAt: now - 600 * (i + 1),
      updatedAt: now - 600 * (i + 1),
      read: false,
    }));
  }

  private deliver(endpoint: string, payload: unknown) {
    if (endpoint !== this.endpoint) throw new Error(`push sent to an unknown endpoint: ${new URL(endpoint).host}`);
    this.pushes.push(payload);
  }

  get unread() {
    return this.items.filter((i) => !i.read).length;
  }

  /** Make the browser's Push API work without a real push service. Call before goto. */
  async stubBrowserPush(page: Page) {
    await page.addInitScript((endpointUrl) => {
      const b64 = (n: number, fill: number) =>
        btoa(String.fromCharCode(...new Uint8Array(n).fill(fill)))
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");
      const keys = { p256dh: b64(65, 4), auth: b64(16, 9) };
      let sub: object | null = null;
      const make = () => ({
        endpoint: endpointUrl,
        toJSON: () => ({ endpoint: endpointUrl, keys }),
        unsubscribe: async () => {
          sub = null;
          return true;
        },
      });
      PushManager.prototype.subscribe = async () => {
        sub = make();
        return sub as PushSubscription;
      };
      PushManager.prototype.getSubscription = async () => sub as PushSubscription | null;
    }, this.endpoint);
  }

  async attach(page: Page) {
    await page.route(/\/api\/v1\/(notifications|push)(\/|\?|$)/, (route) => this.handle(route));
  }

  private async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    const method = req.method();
    const body = (req.postDataJSON?.() ?? {}) as Record<string, unknown>;
    const json = (j: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", json: j });

    if (path === "/notifications" && method === "GET")
      return json({ items: [...this.items].sort((a, b) => b.updatedAt - a.updatedAt), nextCursor: null });
    if (path === "/notifications/unread") return json({ count: this.unread });
    if (path === "/notifications/read") {
      const ids = body.ids as number[] | undefined;
      for (const i of this.items) if (body.all || ids?.includes(i.id)) i.read = true;
      return json({ ok: true, count: this.unread });
    }
    if (path === "/notifications/prefs" && method === "GET")
      return json({
        settings: { quietStart: null, quietEnd: null, tzOffset: 0, digest: false, pausedUntil: null, showPreviews: false, newVault: "off" },
        overrides: this.overrides,
        muted: [],
        newVaultModes: ["off", "first_of_day", "hourly_digest"],
        kinds: KINDS,
        pushAvailable: true,
      });
    if (path === "/notifications/prefs" && method === "PUT") {
      this.puts.push(body);
      for (const p of (body.prefs ?? []) as { kind: string; channel: string; enabled: boolean }[])
        this.overrides = [...this.overrides.filter((o) => !(o.kind === p.kind && o.channel === p.channel)), p];
      return json({ ok: true });
    }
    if (path === "/push/key") return json({ enabled: true, publicKey: Buffer.alloc(65, 4).toString("base64url") });
    if (path === "/push/subscription" && method === "POST") {
      this.subscription = { endpoint: body.endpoint as string, keys: body.keys as { p256dh: string; auth: string } };
      return json({ ok: true });
    }
    if (path === "/push/subscription" && method === "DELETE") {
      this.subscription = null;
      return json({ ok: true });
    }
    if (path === "/notifications/test" && method === "POST") {
      const now = Math.floor(Date.now() / 1000);
      const id = this.items.length + 1;
      this.items.push({
        id,
        kind: "result_ready",
        title: "Perfect ticket! You cracked the vault",
        body: "Your share of the pot is ready to claim",
        url: "/vault/42",
        count: 1,
        actor: null,
        createdAt: now,
        updatedAt: now,
        read: false,
      });
      // What the PushSender does: POST the payload to the device's endpoint.
      if (this.subscription)
        this.deliver(this.subscription.endpoint, {
          title: "Perfect ticket! You cracked the vault",
          body: "Your share of the pot is ready to claim",
          url: "/play/vault/42",
          tag: `result:${id}`,
        });
      return json({ ok: true, id });
    }
    return json({ error: { code: "not_found", message: "no" } }, 404);
  }
}
