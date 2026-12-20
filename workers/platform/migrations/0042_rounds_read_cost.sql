-- Keep the minute cron's reads flat as settled rounds pile up (D1 free tier: 5M rows read a day).
-- A round is added every 15 minutes, so anything that walks `rounds` costs more every day.

-- derivePools (src/indexer/apply.ts): the newest settle of one pool.
CREATE INDEX IF NOT EXISTS rounds_settled_by_pool_slot ON rounds (pool, closed_slot)
  WHERE state = 1 AND carry_after IS NOT NULL;

-- reconcile (src/indexer/reconcile.ts): "state = 0 OR needs_refresh = 1" scans every round unless
-- both halves have an index.
CREATE INDEX IF NOT EXISTS rounds_needs_refresh ON rounds (needs_refresh) WHERE needs_refresh = 1;
