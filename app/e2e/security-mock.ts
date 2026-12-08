// The Worker's security routes, answered in the browser: /security/config, /legal/*, /play-limits/*.
// A small stateful fake so a spec can set a limit, start a cool-off and see the app react.
import type { Page, Route } from "@playwright/test";
import { LEGAL_VERSION, type PlayLimitsState } from "../../packages/shared/src/security";

export interface SecurityMockOptions {
  ageGate?: boolean;
  playLimits?: boolean;
  /** Start with limits already set. */
  limits?: Partial<PlayLimitsState>;
  /** Answer 401 on the signed-in routes. */
  signedOut?: boolean;
  /** GET /play-limits/me fails with a 500. */
  loadFails?: boolean;
}

const DAY = 86_400;

export class SecurityMock {
  accepted = false;
  calls: string[] = [];
  puts: unknown[] = [];
  state: PlayLimitsState;
  constructor(readonly options: SecurityMockOptions = {}) {
    const now = Math.floor(Date.now() / 1000);
    this.state = {
      enabled: true,
      limits: { dailyTickets: 10, reminderMinutes: null },
      pending: null,
      ticketsToday: 2,
      coolOffUntil: null,
      now,
      ...options.limits,
    };
  }

  async attach(page: Page) {
    await page.route(/\/api\/v1\/(security|legal|play-limits)\//, (route) => this.handle(route));
  }

  private json(route: Route, body: unknown, status = 200) {
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  }

  private async handle(route: Route) {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1", "");
    const body = req.postData() ? JSON.parse(req.postData() as string) : {};
    this.calls.push(`${req.method()} ${path}`);
    const o = this.options;
    if (path === "/security/config")
      return this.json(route, { ageGate: !!o.ageGate, playLimits: !!o.playLimits, legalVersion: LEGAL_VERSION });
    if (o.signedOut) return this.json(route, { error: { code: "unauthorized", message: "Sign in first" } }, 401);
    this.state.now = Math.floor(Date.now() / 1000);
    if (path === "/legal/status") return this.json(route, this.legal());
    if (path === "/legal/accept") {
      this.accepted = true;
      return this.json(route, this.legal());
    }
    if (path === "/play-limits/me" && req.method() === "GET") {
      if (o.loadFails) return this.json(route, { error: { code: "internal", message: "boom" } }, 500);
      return this.json(route, this.state);
    }
    if (path === "/play-limits/me") {
      this.puts.push(body);
      const cur = this.state.limits;
      const next = {
        dailyTickets: body.dailyTickets === undefined ? cur.dailyTickets : body.dailyTickets,
        reminderMinutes: body.reminderMinutes ?? null,
      };
      const raises = cur.dailyTickets !== null && (next.dailyTickets === null || next.dailyTickets > cur.dailyTickets);
      if (raises) this.state.pending = { limits: next, effectiveAt: this.state.now + DAY };
      else this.state = { ...this.state, limits: next, pending: null };
      return this.json(route, this.state);
    }
    if (path === "/play-limits/cool-off") {
      this.state.coolOffUntil = this.state.now + body.hours * 3600;
      return this.json(route, this.state);
    }
    return this.json(route, { error: { code: "not_found", message: "Route not found" } }, 404);
  }

  private legal() {
    return { enabled: !!this.options.ageGate, version: LEGAL_VERSION, accepted: this.accepted, acceptedAt: this.accepted ? 1 : null };
  }
}
