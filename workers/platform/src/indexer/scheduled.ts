// Owned by workstream: indexer. Cron entry point (runs every minute; stay under 10 ms CPU).
import type { Env } from "../lib/env";

export async function scheduled(
  _controller: ScheduledController,
  _env: Env,
  _ctx: ExecutionContext,
): Promise<void> {}
