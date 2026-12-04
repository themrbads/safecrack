-- notifications review follow-ups. 0012 is already on staging, so these are new statements.

-- Retention and the digest count scan `notifications` by updated_at and read_at with no wallet,
-- and the per-actor daily cap looks rows up by (wallet, actor).
CREATE INDEX idx_notifications_updated ON notifications (updated_at);
CREATE INDEX idx_notifications_actor ON notifications (wallet, actor, updated_at);

-- The counters cleanup deletes by day alone.
CREATE INDEX idx_notification_counters_day ON notification_counters (day);

-- Fan-out plans: consecutive failed pages, so a plan that keeps failing is parked, not retried forever.
ALTER TABLE notification_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_notification_jobs_status ON notification_jobs (status, updated_at);
-- A parked plan is retried after an hour, at most 3 times (jobs.ts).
ALTER TABLE notification_jobs ADD COLUMN requeues INTEGER NOT NULL DEFAULT 0;
