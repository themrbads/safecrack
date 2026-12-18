// A fake /api/v1/tournaments for e2e (the Worker's routes in miniature): the same paths and
// bodies as the contract in docs/roadmap/briefs/tournaments.md, answered in the browser by
// Playwright. Change the public fields before opening a page to get each state.

import type { Page, Route } from "@playwright/test";
import type {
  PersonCard,
  PrizesView,
  RuleCheck,
  StandingRow,
  StandingsPage,
  TournamentView,
  TournamentYou,
} from "../src/features/tournaments/api";
import { MockApi } from "./mock-api";

const NOW = Math.floor(Date.now() / 1000);
const H = 3600;
const D = 86_400;
const USDC = 1_000_000;
export const ME_WALLET = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";
const ROOT = "9f2c1ab07de34c55a1b6e0f4c8d7a3912b5e66f0c4d8a7e1b3f20594d6c7a8e1";
const SIG = "5Kq9aVtHn2bYx7WcPzR4mLdJf8sUeTg3oNvA1iQ6kXyBhC9uDwZpE2rFjM7tSnL4aGv8bYqXc3hKdUe5WmPz1RfN";

const person = (i: number, o: Partial<PersonCard> = {}): PersonCard => ({
  handle: null,
  displayName:
    ["Ace", "Mara", "Jonas", "Priya", "Tobe", "Lena", "Omar", "Yuki", "Sade", "Ravi", "Noor", "Kai", "Bea", "Dev"][i % 14] ?? "Player",
  avatar: `ring-${i % 12}`,
  href: null,
  hidden: false,
  wallet: null,
  ...o,
});

export const view = (id: string, o: Partial<TournamentView> = {}): TournamentView => ({
  id,
  kind: "daily",
  title: `Daily ${id.slice(-10)}`,
  description: "Five calls on SOL and BTC every 15 minutes. Your best ticket in each vault scores.",
  status: "live",
  startsAt: NOW - 6 * H,
  endsAt: NOW + 18 * H,
  registerUntil: NOW + 3 * H,
  entrants: 48,
  maxEntrants: null,
  rules: { version: 1, pointsPerCall: 1, perfectBonus: 3, tails: "count", bestRounds: null, minRounds: 3 },
  entry: {},
  rulesHash: null,
  prizeTotal: String(100 * USDC),
  prizeShares: [5000, 3000, 2000],
  chain: {
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    funded: String(100 * USDC),
    root: null,
    claimDeadline: NOW + 30 * D,
    claims: 0,
    reclaimed: false,
  },
  seriesId: null,
  communityId: null,
  pool: null,
  updatedAt: NOW - 60,
  nextRoundAt: NOW + 600,
  ...o,
});

export const LIVE = view("daily-2026-12-06", { title: "Daily 2026-12-06" });
export const OPEN = view("weekly-2026-12-07", {
  kind: "weekly",
  title: "Weekly from 2026-12-07",
  status: "open",
  startsAt: NOW + 5 * H,
  endsAt: NOW + 7 * D + 5 * H,
  registerUntil: NOW + 2 * D,
  entrants: 12,
  maxEntrants: 100,
  entry: { minLevel: 3, minTickets: 20, maxEntrants: 100 },
  rules: { version: 1, pointsPerCall: 1, perfectBonus: 3, tails: "none", bestRounds: 300, minRounds: 5 },
  prizeTotal: String(500 * USDC),
});
export const POINTS_ONLY = view("community-spring", {
  kind: "community",
  title: "Spring scramble",
  status: "open",
  startsAt: NOW + 2 * D,
  endsAt: NOW + 3 * D,
  registerUntil: NOW + 2 * D,
  entrants: 0,
  prizeTotal: "0",
  prizeShares: [],
  chain: null,
  communityId: "sol-fans",
});
export const PAID = view("daily-2026-12-05", {
  title: "Daily 2026-12-05",
  status: "paid",
  startsAt: NOW - 30 * H,
  endsAt: NOW - 6 * H,
  registerUntil: NOW - 24 * H,
  entrants: 61,
  chain: {
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    funded: String(100 * USDC),
    root: ROOT,
    claimDeadline: NOW + 29 * D,
    claims: 1,
    reclaimed: false,
  },
});
export const SCORING = view("monthly-2026-11", {
  kind: "monthly",
  title: "Monthly championship 2026-11",
  status: "scoring",
  startsAt: NOW - 31 * D,
  endsAt: NOW - 2 * H,
  registerUntil: NOW - 24 * D,
  entrants: 212,
  prizeTotal: String(1000 * USDC),
});

export const PASSING: RuleCheck[] = [
  { rule: "closed", ok: true, text: "Sign-up is open" },
  { rule: "signin", ok: true, text: "You are signed in" },
  { rule: "level", ok: true, text: "Level 3 or higher" },
  { rule: "tickets", ok: true, text: "20 tickets played" },
  { rule: "full", ok: true, text: "88 places left" },
];
export const FAILING: RuleCheck[] = [
  { rule: "closed", ok: true, text: "Sign-up is open" },
  { rule: "signin", ok: true, text: "You are signed in" },
  { rule: "level", ok: false, text: "You need level 3" },
  { rule: "tickets", ok: false, text: "You need 6 more tickets" },
  { rule: "full", ok: true, text: "88 places left" },
];

export interface MockState {
  signedIn: boolean;
  /** "ok" | "empty" | "error" | "off" (404, the Worker's switch is off). */
  list: "ok" | "empty" | "error" | "off";
  items: TournamentView[];
  registered: boolean;
  checks: RuleCheck[];
  standings: "ok" | "empty" | "error" | "pinned";
  prizes: "none" | "posted" | "claimed" | "error";
  /** What POST /claim answers. "off" is what the real Worker does today: 503 with the proof. */
  claim: "off" | "ok";
  /** Milliseconds every answer waits, to photograph the loading skeletons. */
  delay: number;
  /** The viewer's real points; /me adds up to this. */
  myPoints: number;
  /** Make the standings row disagree with /me, to see the mismatch result. */
  rowPoints: number | null;
}

export class TournamentMock {
  s: MockState = {
    signedIn: true,
    list: "ok",
    items: [LIVE, OPEN, POINTS_ONLY, PAID, SCORING],
    registered: false,
    checks: PASSING,
    standings: "ok",
    prizes: "posted",
    claim: "off",
    delay: 0,
    myPoints: 14,
    rowPoints: null,
  };
  calls: string[] = [];
  claimed = false;

  constructor(patch: Partial<MockState> = {}) {
    Object.assign(this.s, patch);
  }

  private myRow(rank: number, points: number): StandingRow {
    return {
      rank,
      person: person(3, { handle: "you", href: "/u/you" }),
      points,
      rounds: 3,
      perfect: 1,
      qualified: true,
      you: true,
      friend: false,
    };
  }

  private rows(): StandingRow[] {
    const rows: StandingRow[] = Array.from({ length: 12 }, (_, i) => ({
      rank: i + 1,
      person:
        i === 3
          ? person(i, { hidden: true, displayName: null })
          : person(i, { handle: i === 0 ? "ace" : null, href: i === 3 ? null : `/u/p${i}` }),
      points: 60 - i * 4,
      rounds: 12 - (i >> 1),
      perfect: Math.max(0, 4 - (i >> 1)),
      qualified: true,
      you: false,
      friend: i === 1 || i === 5,
    }));
    if (this.s.standings !== "pinned" && this.s.signedIn && this.s.registered) rows[6] = this.myRow(7, this.s.rowPoints ?? this.s.myPoints);
    rows.push(
      { rank: 0, person: person(9), points: 2, rounds: 1, perfect: 0, qualified: false, you: false, friend: false },
      { rank: 0, person: person(10), points: 0, rounds: 0, perfect: 0, qualified: false, you: false, friend: false },
    );
    return rows;
  }

  private standingsPage(cursor: string | null): StandingsPage | "error" {
    if (this.s.standings === "error") return "error";
    if (this.s.standings === "empty") return { tournamentId: "x", updatedAt: NOW - 60, rows: [], me: null, next: null, total: 0 };
    if (this.s.standings === "pinned") {
      const rows = this.rows().slice(0, 10);
      const more = this.rows()
        .slice(10, 12)
        .map((r, i) => ({ ...r, rank: 11 + i, person: person(11 + i) }));
      const me = this.myRow(87, this.s.rowPoints ?? this.s.myPoints);
      return cursor
        ? { tournamentId: "x", updatedAt: NOW - 60, rows: more, me, next: null, total: 143 }
        : { tournamentId: "x", updatedAt: NOW - 60, rows, me, next: "page-2", total: 143 };
    }
    const rows = this.rows();
    return { tournamentId: "x", updatedAt: NOW - 60, rows, me: null, next: null, total: rows.length };
  }

  private prizeView(): PrizesView | "error" | "none" {
    if (this.s.prizes === "error") return "error";
    if (this.s.prizes === "none") return "none";
    const claimed = this.s.prizes === "claimed" || this.claimed;
    const amounts = [50, 30, 20];
    return {
      tournamentId: "x",
      status: "paid",
      root: ROOT,
      rootSig: SIG,
      claimDeadline: NOW + 29 * D + 5 * H,
      total: String(100 * USDC),
      rows: amounts.map((a, i) => ({
        rank: i + 1,
        person:
          i === 1 ? person(2, { hidden: true }) : i === 2 && this.s.signedIn ? person(3, { handle: "you", href: "/u/you" }) : person(i),
        amount: i === 1 ? null : String(a * USDC),
        claimed: i === 0 || (i === 2 && claimed),
        you: i === 2 && this.s.signedIn,
      })),
      leaves: [ROOT, ROOT, ROOT],
      leavesComplete: false,
      rootMatches: true,
      mine: this.s.signedIn ? { amount: String(20 * USDC), proof: [ROOT], index: 2, claimed } : null,
    };
  }

  private you(): TournamentYou {
    return {
      signedIn: this.s.signedIn,
      registered: this.s.registered,
      canRegister: this.s.checks.every((c) => c.ok),
      checks: this.s.checks,
    };
  }

  private async handle(route: Route) {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    this.calls.push(`${method} ${path}${url.search}`);
    if (this.s.delay) await new Promise((r) => setTimeout(r, this.s.delay));
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", json: body });
    const err = (status: number, code: string, message: string, details?: unknown) => json({ error: { code, message, details } }, status);

    if (path === "/me") return this.s.signedIn ? json({ wallet: ME_WALLET }) : err(401, "unauthorized", "Sign in first");
    if (path === "/tournaments") {
      if (this.s.list === "off") return err(404, "not_found", "Not found");
      if (this.s.list === "error") return err(500, "internal", "The tournament service is down");
      return json({ items: this.s.list === "empty" ? [] : this.s.items, now: NOW });
    }
    if (path === "/tournaments/mine") {
      if (!this.s.signedIn) return err(401, "unauthorized", "Sign in first");
      return json({
        items: [
          { tournament: PAID, rank: 3, points: 38, prize: String(20 * USDC) },
          { tournament: view("daily-2026-12-04", { title: "Daily 2026-12-04", status: "paid" }), rank: 0, points: 2, prize: "0" },
        ],
      });
    }
    const m = /^\/tournaments\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
    if (!m) return err(404, "not_found", "Not found");
    const [, id = "", sub] = m;
    const t = this.s.items.find((x) => x.id === id);
    if (!t) return err(404, "not_found", "No such tournament");
    if (!sub)
      return json({
        tournament: t,
        you: this.you(),
        announcements: id === LIVE.id ? [{ id: 1, text: "Vault 4 of the day is a big mover. Good luck.", createdAt: NOW - 40 * 60 }] : [],
      });
    if (sub === "register") {
      if (!this.s.signedIn) return err(401, "unauthorized", "Sign in first");
      if (!this.s.checks.every((c) => c.ok)) return err(403, "forbidden", "You can't join yet", { checks: this.s.checks });
      this.s.registered = true;
      return json({ registered: true, created: true });
    }
    if (sub === "standings") {
      const page = this.standingsPage(url.searchParams.get("cursor"));
      return page === "error" ? err(500, "internal", "Standings are rebuilding") : json({ ...page, tournamentId: id });
    }
    if (sub === "prizes") {
      const v = this.prizeView();
      if (v === "error") return err(500, "internal", "Prizes can't load");
      if (v === "none")
        return json({
          tournamentId: id,
          status: "scoring",
          root: null,
          rootSig: null,
          claimDeadline: null,
          total: t.prizeTotal,
          rows: [],
          leaves: [],
          leavesComplete: true,
          rootMatches: null,
          mine: null,
        });
      return json({ ...v, tournamentId: id });
    }
    if (sub === "claim") {
      if (!this.s.signedIn) return err(401, "unauthorized", "Sign in first");
      // The real route: 503 upstream_unavailable with the leaf's amount, index and proof, until the relayer exists.
      if (this.s.claim === "off")
        return err(503, "upstream_unavailable", "Automatic claiming isn't on yet. Your prize is safe on chain.", {
          amount: String(20 * USDC),
          index: 2,
          proof: [ROOT, ROOT],
        });
      this.claimed = true;
      return json({ signature: SIG });
    }
    if (sub === "me") {
      if (!this.s.signedIn) return err(401, "unauthorized", "Sign in first");
      const rounds = [
        { round: "Rnd1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ticket: "T1", correct: 4, perfect: false, points: 4 },
        { round: "Rnd2bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", ticket: "T2", correct: 5, perfect: true, points: 8 },
        { round: "Rnd3cccccccccccccccccccccccccccccccccccccccc", ticket: "T3", correct: 2, perfect: false, points: 2 },
      ];
      // The real shape: totals, then `history` (best ticket per vault, newest first).
      return json({
        points: this.s.myPoints,
        rounds: rounds.length,
        perfect: 1,
        qualified: true,
        rank: 7,
        history: rounds.map((r, i) => ({ ...r, at: NOW - i * 900 })),
      });
    }
    return err(404, "not_found", "Not found");
  }

  /** Answer /api/v1/tournaments and /api/v1/me (the account check) in the browser. */
  async attach(page: Page) {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await new MockApi({ funded: true }).attach(page);
    await page.route(/\/api\/v1\/(me|tournaments)(\/|\?|$)/, (route) => this.handle(route));
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
}
