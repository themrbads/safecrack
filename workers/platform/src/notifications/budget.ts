// Subrequest budget for the cron tick. A free Worker invocation allows 50 subrequests across the
// indexer and every job, so notifications gets 15 (ADR 0014) and each step spends from a share of
// it. A D1 batch counts as one subrequest, and so does a Durable Object call.
export interface CallBudget {
  /** Subrequests still available to this step. */
  readonly left: number;
  spend(k?: number): void;
}

export class Budget implements CallBudget {
  private used = 0;
  constructor(
    private readonly max: number,
    private readonly parent?: CallBudget,
  ) {}
  get left(): number {
    return Math.min(this.max - this.used, this.parent?.left ?? Number.POSITIVE_INFINITY);
  }
  spend(k = 1): void {
    this.used += k;
    this.parent?.spend(k);
  }
  /** A step's share: it can't spend more than `max`, and what it spends comes off this budget too. */
  share(max: number): Budget {
    return new Budget(max, this);
  }
}
