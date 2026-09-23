-- What the reminder scheduler has already done, so a restart cannot repeat it.
--
-- The primary key IS the idempotency guarantee: one row per (event, scheduled
-- instant), the same shape redeem_attempts uses. `fire_at` is the instant the
-- reminder was due, never the moment it was sent.
--
-- status:
--   sent   — delivered to the channel
--   missed — came due while the bot was down. Recorded so it is reported once
--            and not re-reported on every later boot. Never re-sent: a reminder
--            that lies about its timing is worse than none.

CREATE TABLE reminder_fires (
    event_id    TEXT NOT NULL,
    fire_at     TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('sent', 'missed')),
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (event_id, fire_at)
);

-- Supports the startup prune, which is by age.
CREATE INDEX idx_reminder_fires_fire_at ON reminder_fires (fire_at);
