-- Safety hardening after the moderation review. Never edit 0010; this adds to it.
-- One open report per reporter and target, enforced by the database. createReport checks first
-- for a fast answer, but only this index stops five parallel requests from one wallet each
-- inserting a row and walking a target over the brigading threshold.
CREATE UNIQUE INDEX idx_reports_open_once ON reports (reporter, target_kind, target_id) WHERE status = 'open';
-- Brigading counts distinct reporters in a time window.
CREATE INDEX idx_reports_target_open_reporter ON reports (target_kind, target_id, status, reporter);
-- Every report writes to each index on `reports`, so keep only the ones a query uses.
-- (reporter, target) lookups are served by the unique index for open rows and by
-- idx_reports_reporter_time for the rest, so this one is redundant.
DROP INDEX idx_reports_reporter_target;
