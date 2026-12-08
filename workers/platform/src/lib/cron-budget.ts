// Keep the Free plan's 50 external requests local to one scheduled invocation.
export const CRON_EXTERNAL_LIMIT = 50;

export class CronBudgetExceeded extends Error {
  constructor(resource: "D1" | "external" = "external") {
    super(`Cron ${resource} subrequest budget exhausted`);
  }
}

export class CronBudget {
  private spent = 0;
  readonly d1 = new CronD1Budget();

  constructor(private readonly send: typeof fetch = fetch) {}

  get remaining(): number {
    return CRON_EXTERNAL_LIMIT - this.spent;
  }

  fetch: typeof fetch = async (input, init) => {
    if (this.remaining === 0) throw new CronBudgetExceeded();
    this.spent++;
    // A followed redirect would spend an additional request outside the counter, so redirects
    // are never followed. Workers only accept "follow" or "manual" (miniflare also takes "error",
    // which hid this in tests), so ask for "manual" and turn an unasked-for 3xx into an error.
    const send = this.send;
    const res = await send(input, { ...init, redirect: "manual" });
    if (init?.redirect !== "manual" && res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      throw new TypeError(`redirect ${res.status} refused by the cron budget`);
    }
    return res;
  };
}

export function isSubrequestLimit(error: unknown): boolean {
  return (
    error instanceof CronBudgetExceeded ||
    /too many subrequests|too many API requests by single Worker invocation/i.test(String(error))
  );
}

// D1 counts executed queries and batches, not prepared statements or bound parameters.
export const CRON_D1_LIMIT = 50;

class MeteredStatement implements D1PreparedStatement {
  constructor(
    readonly statement: D1PreparedStatement,
    private readonly spend: () => void,
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new MeteredStatement(this.statement.bind(...values), this.spend);
  }

  first<T = unknown>(column: string): Promise<T | null>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  async first<T>(column?: string): Promise<T | null> {
    this.spend();
    return column === undefined ? this.statement.first<T>() : this.statement.first<T>(column);
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    this.spend();
    return this.statement.all<T>();
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    this.spend();
    return this.statement.run<T>();
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    this.spend();
    return options?.columnNames
      ? this.statement.raw<T>({ columnNames: true })
      : this.statement.raw<T>();
  }
}

export class CronD1Budget {
  private used = 0;

  get remaining(): number {
    return CRON_D1_LIMIT - this.used;
  }

  /** Check a whole unit before its first write or external side effect. */
  require(calls: number, reserved = 0): void {
    if (calls + reserved > this.remaining) throw new CronBudgetExceeded("D1");
  }

  bind(db: D1Database, reserved = 0): D1Database {
    const spend = (calls = 1) => {
      this.require(calls, reserved);
      this.used += calls;
    };
    const prepare = (binding: Pick<D1Database, "prepare">, sql: string) =>
      new MeteredStatement(binding.prepare(sql), spend);
    const batch = async <T>(binding: Pick<D1Database, "batch">, stmts: D1PreparedStatement[]) => {
      spend();
      return binding.batch<T>(stmts.map((s) => (s instanceof MeteredStatement ? s.statement : s)));
    };
    return {
      prepare: (sql) => prepare(db, sql),
      batch: (stmts) => batch(db, stmts),
      async exec(sql) {
        // The D1 exec API takes one statement per line.
        spend(Math.max(1, sql.split("\n").filter((query) => query.trim()).length));
        return db.exec(sql);
      },
      async dump() {
        spend();
        return db.dump();
      },
      withSession(constraint) {
        const session = db.withSession(constraint);
        return {
          prepare: (sql) => prepare(session, sql),
          batch: (stmts) => batch(session, stmts),
          getBookmark: () => session.getBookmark(),
        };
      },
    };
  }
}
