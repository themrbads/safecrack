-- Per-block opaque references for private block lists and self-export cursors.
ALTER TABLE blocks ADD COLUMN block_ref TEXT;
UPDATE blocks SET block_ref = 'b_' || lower(hex(randomblob(16)));
CREATE UNIQUE INDEX idx_blocks_ref ON blocks (blocker, block_ref);

-- Give legacy writers a reference during a rolling deployment.
CREATE TRIGGER blocks_default_ref AFTER INSERT ON blocks
WHEN NEW.block_ref IS NULL
BEGIN
  UPDATE blocks SET block_ref = 'b_' || lower(hex(randomblob(16)))
    WHERE blocker = NEW.blocker AND blocked = NEW.blocked;
END;
