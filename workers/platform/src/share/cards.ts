// Owned by workstream: sharing-growth. Branded 1200x630 share cards, drawn from a small model.
// A model holds only public data, already privacy-filtered (src/share/targets.ts builds it).
// Its hash names the stored PNG, so a card renders once per content and then is just bytes.
import { COLORS, MONO, SANS, SYMBOL_INDEX, SYMBOL_RING, WORDMARK } from "./card-font";
import {
  Canvas,
  fill,
  fit,
  flatten,
  measure,
  type Rgb,
  roundRect,
  strokeRoundRect,
  text,
} from "./raster";

export const CARD_W = 1200;
export const CARD_H = 630;
/** Bump when the drawing changes, so stored cards re-render. */
export const CARD_VERSION = 1;

/** One call on a card. `yes: null` is an open question (an open vault); `hit` is known once settled. */
export type Call = { label: string; yes: boolean | null; hit?: boolean | null };

export type CardModel =
  | {
      kind: "vault";
      roundId: string;
      state: "open" | "settled" | "void";
      pot: string; // play-USDC, formatted
      tickets: number;
      winners: number | null;
      /** The result as calls (settled vaults), else the leg labels with no answer. */
      calls: Call[] | null;
      legs: string[];
    }
  | {
      kind: "ticket";
      roundId: string;
      outcome: "pending" | "won" | "lost" | "refunded";
      /** Name to show: handle, short wallet, or null when the player hid it. */
      who: string | null;
      calls: Call[];
      score: number | null;
      payout: string | null;
    }
  | {
      kind: "profile";
      who: string | null;
      tickets: number;
      vaults: number;
      won: number;
      firstTicketAt: number | null;
    }
  | { kind: "achievement"; who: string | null; name: string; description: string }
  | {
      kind: "tournament";
      name: string;
      rows: { rank: number; name: string; score: string }[];
      sample: boolean;
    }
  | { kind: "community"; name: string; line: string; sample: boolean }
  | { kind: "invite" }
  | { kind: "default" };

const C = COLORS;
const PAD = 72;

/** sha-256 of version + host + model, first 16 hex chars. Same content, same card, same URL. */
export async function cardHash(model: CardModel, host: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([CARD_VERSION, host, model]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function brand(c: Canvas) {
  // Five-arc symbol (64 grid) at 56 px, brass index in the gap, then the wordmark.
  const s = 56 / 64;
  const t = { scale: s, tx: PAD, ty: 52 };
  fill(c, flatten(SYMBOL_RING, t), C["ink-1"]);
  fill(c, flatten(SYMBOL_INDEX, t), C.brass);
  // Wordmark: cap height ~700 units -> 26 px.
  fill(c, flatten(WORDMARK, { scale: 26 / 700, tx: PAD + 72, ty: 52 + 41 }), C["ink-1"]);
}

function kicker(c: Canvas, s: string, color: Rgb = C["ink-3"]) {
  text(c, MONO, s.toUpperCase(), PAD, 196, 24, color, 0.04);
}

function headline(c: Canvas, s: string, y = 282, size = 76, color: Rgb = C["ink-1"]) {
  const t = fit(SANS, s, size, CARD_W - 2 * PAD);
  text(c, SANS, t, PAD, y, size, color);
}

function footer(c: Canvas, host: string, left: string) {
  fill(
    c,
    flatten(`M0 ${CARD_H - 84}H${CARD_W}V${CARD_H - 83}H0Z`, { scale: 1, tx: 0, ty: 0 }),
    C["line-2"],
  );
  text(c, MONO, fit(MONO, left, 24, 700), PAD, CARD_H - 34, 24, C["ink-2"]);
  const h = fit(MONO, host, 24, 520);
  text(c, MONO, h, CARD_W - PAD - measure(MONO, h, 24), CARD_H - 34, 24, C["ink-3"]);
}

/** Five call chips: leg label above, YES filled or NO outlined, hit/miss when known. */
function calls(c: Canvas, list: Call[], y: number) {
  const n = Math.max(1, list.length);
  const gap = 16;
  const w = (CARD_W - 2 * PAD - gap * (n - 1)) / n;
  list.forEach((call, i) => {
    const x = PAD + i * (w + gap);
    const label = fit(MONO, call.label, 19, w - 4);
    text(c, MONO, label, x, y, 19, C["ink-3"]);
    const top = y + 18;
    const h = 66;
    const answered = call.hit !== undefined && call.hit !== null;
    const miss = answered && !call.hit;
    if (call.yes === true) {
      fill(
        c,
        flatten(roundRect(x, top, w, h, 12), { scale: 1, tx: 0, ty: 0 }),
        miss ? C["bg-3"] : C["ink-1"],
      );
      if (call.hit) strokeRoundRect(c, x, top, w, h, 12, 4, C.hit);
    } else {
      strokeRoundRect(
        c,
        x,
        top,
        w,
        h,
        12,
        call.hit ? 4 : 3,
        call.hit ? C.hit : miss || call.yes === null ? C["line-2"] : C["ink-1"],
      );
    }
    const word = call.yes === null ? "?" : call.yes ? "YES" : "NO";
    const ink = miss || call.yes === null ? C["ink-3"] : call.yes ? C["on-ink"] : C["ink-1"];
    text(c, SANS, word, x + (w - measure(SANS, word, 32)) / 2, top + 45, 32, ink);
  });
}

function stats(c: Canvas, items: [string, string][], y: number) {
  let x = PAD;
  for (const [value, label] of items) {
    const end = text(c, SANS, value, x, y, 52, C["ink-1"]);
    text(c, MONO, label.toUpperCase(), x, y + 38, 20, C["ink-3"], 0.04);
    x = Math.max(end, x + measure(MONO, label.toUpperCase(), 20, 0.04)) + 64;
  }
}

/** Draw a card. `host` is the site the card links to (from the request origin). */
export function drawCard(model: CardModel, host: string): Canvas {
  const c = new Canvas(CARD_W, CARD_H, C["bg-1"]);
  brand(c);
  switch (model.kind) {
    case "vault": {
      const state =
        model.state === "open"
          ? "taking tickets"
          : model.state === "void"
            ? "void, refunded"
            : "settled";
      kicker(
        c,
        `Vault #${model.roundId} · ${state}`,
        model.state === "open" ? C.signal : C["ink-3"],
      );
      const head =
        model.state === "settled"
          ? model.winners
            ? `Cracked by ${model.winners} ${model.winners === 1 ? "ticket" : "tickets"}`
            : "Nobody cracked it"
          : model.state === "void"
            ? "Vault voided"
            : `${model.pot} in the pot`;
      headline(c, head);
      calls(c, model.calls ?? model.legs.slice(0, 5).map((label) => ({ label, yes: null })), 360);
      footer(c, host, `${model.tickets} tickets · pot ${model.pot}`);
      break;
    }
    case "ticket": {
      const label =
        model.outcome === "won"
          ? "Cracked it"
          : model.outcome === "lost"
            ? "Ticket"
            : model.outcome === "refunded"
              ? "Refunded"
              : "Ticket in";
      kicker(c, `Vault #${model.roundId} · ${label}`, model.outcome === "won" ? C.hit : C["ink-3"]);
      const head =
        model.outcome === "won"
          ? `All five right${model.payout ? ` · ${model.payout}` : ""}`
          : model.outcome === "lost" && model.score !== null
            ? `${model.score} of 5 right`
            : model.outcome === "refunded"
              ? "Vault voided, ticket refunded"
              : "My five calls";
      headline(c, head, 282, 76, model.outcome === "won" ? C.hit : C["ink-1"]);
      calls(c, model.calls, 360);
      footer(c, host, model.who ? `by ${model.who}` : "Tail this ticket or beat it");
      break;
    }
    case "profile": {
      kicker(c, "Player");
      headline(c, model.who ?? "A Safecrack player");
      stats(
        c,
        [
          [String(model.tickets), "tickets"],
          [String(model.vaults), "vaults"],
          [String(model.won), "cracked"],
        ],
        420,
      );
      footer(c, host, "Five calls on SOL and BTC every 15 minutes");
      break;
    }
    case "achievement": {
      kicker(c, model.who ? `Achievement · ${model.who}` : "Achievement", C.brass);
      headline(c, model.name);
      text(c, SANS, fit(SANS, model.description, 34, CARD_W - 2 * PAD), PAD, 350, 34, C["ink-2"]);
      footer(c, host, "Unlocked on Safecrack");
      break;
    }
    case "tournament": {
      kicker(c, model.sample ? "Tournament · preview" : "Tournament standings");
      headline(c, model.name, 270, 64);
      model.rows.slice(0, 3).forEach((r, i) => {
        const y = 350 + i * 56;
        text(c, MONO, `${r.rank}.`, PAD, y, 30, C["ink-3"]);
        text(c, SANS, fit(SANS, r.name, 34, 700), PAD + 70, y, 34, C["ink-1"]);
        text(c, MONO, r.score, CARD_W - PAD - measure(MONO, r.score, 30), y, 30, C["ink-2"]);
      });
      footer(c, host, "Join the competition");
      break;
    }
    case "community": {
      kicker(c, model.sample ? "Community · preview" : "Community competition");
      headline(c, model.name);
      text(c, SANS, fit(SANS, model.line, 34, CARD_W - 2 * PAD), PAD, 350, 34, C["ink-2"]);
      footer(c, host, "Make your calls together");
      break;
    }
    case "invite": {
      kicker(c, "You're invited", C.brass);
      headline(c, "Crack the vault");
      text(c, SANS, "Five yes-or-no calls on SOL and BTC.", PAD, 350, 38, C["ink-2"]);
      text(c, SANS, "All five right splits the pot.", PAD, 400, 38, C["ink-2"]);
      footer(c, host, "Every 15 minutes · devnet, play money");
      break;
    }
    case "default": {
      kicker(c, "A vault every 15 minutes", C.brass);
      headline(c, "Five calls. One pot.");
      text(c, SANS, "Make five yes-or-no calls on SOL and BTC.", PAD, 350, 38, C["ink-2"]);
      text(c, SANS, "All five right splits the pot.", PAD, 400, 38, C["ink-2"]);
      footer(c, host, "Solana devnet · play money");
      break;
    }
  }
  return c;
}
