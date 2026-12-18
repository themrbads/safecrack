import { ApiError, NetworkError } from "./errors.js";
import { defaultSleep, Http, type HttpOptions } from "./http.js";
import type {
  Board,
  BoardParams,
  Health,
  Page,
  PageParams,
  PlayerStats,
  Profile,
  Tournament,
  TournamentDetail,
  TournamentStatus,
  Vault,
  VaultCrowd,
  VaultDetail,
  VaultResult,
  VaultStatus,
} from "./types.js";
import { type ProofReport, type RoundProof, verifyProof } from "./verify.js";
import type { WebhookEvent, WebhookEventType } from "./webhooks.js";

const enc = encodeURIComponent;

/** Walk every page of a list call. */
async function* walk<T, P extends PageParams>(
  list: (p: P) => Promise<Page<T>>,
  params: P,
): AsyncGenerator<T, void, undefined> {
  let cursor = params.cursor;
  for (;;) {
    const page = await list({ ...params, cursor });
    yield* page.data;
    if (!page.next) return;
    cursor = page.next;
  }
}

class VaultsApi {
  constructor(private readonly http: Http) {}
  list(p: PageParams & { status?: VaultStatus } = {}): Promise<Page<Vault>> {
    return this.http.json("/vaults", { query: { ...p } });
  }
  /** Every vault matching `p`, page after page. */
  all(p: PageParams & { status?: VaultStatus } = {}): AsyncGenerator<Vault, void, undefined> {
    return walk((q) => this.list(q), p);
  }
  get(roundId: string): Promise<VaultDetail> {
    return this.http.json(`/vaults/${enc(roundId)}`);
  }
  result(roundId: string): Promise<VaultResult> {
    return this.http.json(`/vaults/${enc(roundId)}/result`);
  }
  crowd(roundId: string): Promise<VaultCrowd> {
    return this.http.json(`/vaults/${enc(roundId)}/crowd`);
  }
}

class ProfilesApi {
  constructor(private readonly http: Http) {}
  /** A private profile answers `NotFoundError`, the same as a handle that does not exist. */
  get(handle: string): Promise<Profile> {
    return this.http.json(`/profiles/${enc(handle)}`);
  }
  stats(handle: string): Promise<PlayerStats> {
    return this.http.json(`/profiles/${enc(handle)}/stats`);
  }
}

class LeaderboardsApi {
  constructor(private readonly http: Http) {}
  /** `board` is `global` or `community:<id>`. */
  get(board: string, p: BoardParams = {}): Promise<Board> {
    return this.http.json(`/leaderboards/${enc(board)}`, { query: { ...p } });
  }
}

class TournamentsApi {
  constructor(private readonly http: Http) {}
  list(p: PageParams & { status?: TournamentStatus } = {}): Promise<Page<Tournament>> {
    return this.http.json("/tournaments", { query: { ...p } });
  }
  all(
    p: PageParams & { status?: TournamentStatus } = {},
  ): AsyncGenerator<Tournament, void, undefined> {
    return walk((q) => this.list(q), p);
  }
  get(id: string): Promise<TournamentDetail> {
    return this.http.json(`/tournaments/${enc(id)}`);
  }
}

class RoundsApi {
  constructor(private readonly http: Http) {}
  /** The settlement proof exactly as the API serves it. */
  proof(roundId: string): Promise<RoundProof> {
    return this.http.json(`/rounds/${enc(roundId)}/verify`);
  }
  /**
   * Fetch the proof, then re-compute the result mask, winners and share on your machine and compare
   * them with what was settled. `report.ok` is false if anything differs. Nothing here trusts a
   * field the API computed, except the raw prices and ticket counts the chain holds.
   */
  async verify(roundId: string): Promise<ProofReport> {
    return verifyProof(await this.proof(roundId));
  }
}

export interface DatasetOptions {
  format?: "jsonl" | "csv";
  /** Extra query fields the dataset accepts, such as `from` and `to` (a day, at most 30 days apart). */
  query?: Record<string, string | number>;
  signal?: AbortSignal;
}

class DatasetsApi {
  constructor(private readonly http: Http) {}
  /**
   * Stream a dataset one row at a time. Rows come page by page (the server cuts each page and
   * names the next cursor in `X-Next-Cursor`), so a long export never sits in memory.
   * `jsonl` yields objects; `csv` yields the header row first, then arrays of text.
   */
  async *stream(
    name: string,
    opts: DatasetOptions = {},
  ): AsyncGenerator<Record<string, unknown> | string[], void, undefined> {
    const format = opts.format ?? "jsonl";
    let cursor: string | undefined;
    for (;;) {
      const r = await this.http.send(`/datasets/${enc(name)}.${format}`, {
        query: { ...opts.query, cursor },
        headers: { accept: format === "csv" ? "text/csv" : "application/x-ndjson" },
        signal: opts.signal,
      });
      const text = await r.response.text();
      if (format === "jsonl") {
        for (const line of text.split("\n"))
          if (line.trim()) yield JSON.parse(line) as Record<string, unknown>;
      } else {
        yield* parseCsv(text);
      }
      cursor = r.headers.get("x-next-cursor") ?? undefined;
      if (!cursor) return;
    }
  }
}

/** RFC 4180: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface PollOptions {
  /** Cursor from a previous run. Omit to start from now. */
  after?: string;
  types?: WebhookEventType[];
  /** 1 to 100. Default 50. */
  limit?: number;
  /** Wait between calls when nothing is new. Default 20 000 (the API asks for no faster). */
  intervalMs?: number;
  /** Stop the loop. */
  signal?: AbortSignal;
  /** Called with the cursor after each batch, so you can store it and resume after a restart. */
  onCursor?: (cursor: string) => void;
}

interface EventsPage {
  data: WebhookEvent[];
  next: string;
}

class EventsApi {
  constructor(
    private readonly http: Http,
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
    private readonly random: () => number,
  ) {}

  /** One page of events after a cursor. Without `after` you get no events and the current cursor. */
  list(
    p: { after?: string; types?: WebhookEventType[]; limit?: number } = {},
  ): Promise<EventsPage> {
    return this.http.json("/events", {
      query: { after: p.after, types: p.types?.join(","), limit: p.limit },
    });
  }

  /**
   * Follow events as they happen, with no webhook endpoint of your own. A loop of cheap polls:
   * it sends the last ETag (an unchanged answer is a 304 that costs nothing), waits `intervalMs`
   * when nothing is new, and backs off with jitter (up to 5 minutes) after errors. Rate limits
   * and server errors never end the loop; a bad key does (it throws `AuthError`). Delivery is at
   * least once across restarts: dedupe on `event.id`.
   */
  async *poll(opts: PollOptions = {}): AsyncGenerator<WebhookEvent, void, undefined> {
    const interval = opts.intervalMs ?? 20_000;
    let cursor = opts.after;
    let etag: string | undefined;
    let failures = 0;
    while (!opts.signal?.aborted) {
      let wait = interval;
      try {
        const r = await this.http.send("/events", {
          query: { after: cursor, types: opts.types?.join(","), limit: opts.limit },
          headers: etag ? { "if-none-match": etag } : undefined,
          signal: opts.signal,
        });
        failures = 0;
        if (r.status !== 304) {
          etag = r.headers.get("etag") ?? undefined;
          const page = (await r.response.json()) as EventsPage;
          yield* page.data;
          const moved = page.next !== cursor;
          cursor = page.next;
          if (moved) opts.onCursor?.(cursor);
          // The cursor moved with rows in hand: there may be more, ask again at once.
          if (page.data.length > 0 && moved) wait = 0;
        }
      } catch (e) {
        if (opts.signal?.aborted) return;
        // A bad key, a missing route or a bad request will not fix itself: stop.
        if (e instanceof ApiError && e.status < 500 && e.status !== 429) throw e;
        if (!(e instanceof ApiError || e instanceof NetworkError)) throw e;
        failures++;
        wait = Math.floor(this.random() * Math.min(300_000, interval * 2 ** Math.min(failures, 8)));
      }
      if (wait > 0) await this.sleep(wait, opts.signal);
    }
  }
}

export interface SafecrackOptions extends HttpOptions {}

/**
 * The client. Keep the API key on your server: a key in a browser bundle is a key anyone can copy
 * (the API allows browser calls for demos, but a leaked key is yours to revoke).
 */
export class Safecrack {
  readonly vaults: VaultsApi;
  readonly profiles: ProfilesApi;
  readonly leaderboards: LeaderboardsApi;
  readonly tournaments: TournamentsApi;
  readonly rounds: RoundsApi;
  readonly datasets: DatasetsApi;
  readonly events: EventsApi;
  private readonly http: Http;

  constructor(options: SafecrackOptions) {
    this.http = new Http(options);
    this.vaults = new VaultsApi(this.http);
    this.profiles = new ProfilesApi(this.http);
    this.leaderboards = new LeaderboardsApi(this.http);
    this.tournaments = new TournamentsApi(this.http);
    this.rounds = new RoundsApi(this.http);
    this.datasets = new DatasetsApi(this.http);
    this.events = new EventsApi(
      this.http,
      options.sleep ?? defaultSleep,
      options.random ?? Math.random,
    );
  }

  /** Is the API up, and which tier does this key run under. */
  health(): Promise<Health> {
    return this.http.json("/health");
  }
}
