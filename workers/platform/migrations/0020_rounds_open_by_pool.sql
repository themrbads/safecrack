-- Owned by workstream: vault-modes. The /modes registry sums tickets and stakes of each pool's open
-- rounds (workers/platform/src/modes/registry.ts). Without this it scans every round ever indexed.
CREATE INDEX IF NOT EXISTS rounds_open_by_pool ON rounds (pool) WHERE state = 0;
