// Keep the Free plan's 50 external requests local to one scheduled invocation.
export const CRON_EXTERNAL_LIMIT = 50;

export class CronBudgetExceeded extends Error {
  constructor() {
    super("Cron external subrequest budget exhausted");
  }
}

export class CronBudget {
  private spent = 0;

  constructor(private readonly send: typeof fetch = fetch) {}

  get remaining(): number {
    return CRON_EXTERNAL_LIMIT - this.spent;
  }

  fetch: typeof fetch = async (input, init) => {
    if (this.remaining === 0) throw new CronBudgetExceeded();
    this.spent++;
    // A followed redirect would spend an additional request outside the counter.
    const send = this.send;
    return send(input, {
      ...init,
      redirect: init?.redirect === "manual" ? "manual" : "error",
    });
  };
}

export function isSubrequestLimit(error: unknown): boolean {
  return (
    error instanceof CronBudgetExceeded ||
    /too many subrequests|too many API requests by single Worker invocation/i.test(String(error))
  );
}
