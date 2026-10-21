-- `status` gains 'failed' and 'skipped', so the ledger stops recording things that
-- did not happen.
--
-- The scheduler claims a row BEFORE it sends, which is what stops a crash mid-batch
-- repeating a ping on the next tick. But it claimed it as 'sent', so a send that
-- then threw — a deleted channel, a permission revoked — was filed as a success.
-- And a digest with nothing to say is claimed before the digest is built, so
-- deliberate silence was also filed as a delivery.
--
-- Fixing either needs a new status value, and SQLite cannot alter a CHECK
-- constraint, so the table is rebuilt. Safe to do plainly: nothing references
-- reminder_fires, migrations run inside a transaction, and this is a disposable
-- ledger pruned at 30 days.
--
-- All four statuses keep the row, so the idempotency guarantee is untouched: the
-- (event_id, fire_at) key is still taken and nothing is retried. Only the label
-- differs.

CREATE TABLE reminder_fires_new (
    event_id    TEXT NOT NULL,
    fire_at     TEXT NOT NULL,
    -- sent    — delivered to the channel
    -- missed  — came due while the bot was down. Reported once, never re-sent: a
    --           reminder that lies about its timing is worse than none.
    -- failed  — attempted, and the send was rejected. Not retried, for the same
    --           reason 'missed' is not.
    -- skipped — nothing to say. A daily summary on a day with no events.
    status      TEXT NOT NULL CHECK (status IN ('sent', 'missed', 'failed', 'skipped')),
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (event_id, fire_at)
);

INSERT INTO reminder_fires_new (event_id, fire_at, status, recorded_at)
SELECT event_id, fire_at, status, recorded_at FROM reminder_fires;

DROP TABLE reminder_fires;

ALTER TABLE reminder_fires_new RENAME TO reminder_fires;

-- Dropping the old table dropped its index with it.
CREATE INDEX idx_reminder_fires_fire_at ON reminder_fires (fire_at);
