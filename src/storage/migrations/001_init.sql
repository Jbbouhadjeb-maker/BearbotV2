-- Initial schema. Mirrors the JSON shape the bot used before SQLite, so this
-- migration is behaviour-neutral: guilds still carry a timezone and start date,
-- and event times are still local to that timezone (UTC-only lands in Phase 3).

CREATE TABLE guilds (
    guild_id         TEXT PRIMARY KEY,
    channel_id       TEXT,
    mention_role_id  TEXT,
    timezone         TEXT NOT NULL DEFAULT 'UTC',
    start_date       TEXT,
    panel_channel_id TEXT,
    panel_message_id TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

CREATE TABLE events (
    id             TEXT PRIMARY KEY,
    guild_id       TEXT NOT NULL REFERENCES guilds (guild_id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    emoji          TEXT,
    -- 'cycle' is reserved for events that run only in certain weeks of the game's
    -- 4-week rotation. Nothing writes it yet; it is listed here because SQLite
    -- cannot alter a CHECK constraint later without rebuilding the whole table.
    type           TEXT NOT NULL CHECK (type IN ('daily', 'weekly', 'interval', 'cycle', 'once')),
    time           TEXT NOT NULL,
    lead           INTEGER NOT NULL DEFAULT 0,
    interval_hours INTEGER,
    days           TEXT NOT NULL DEFAULT '[]', -- JSON array of weekday numbers
    date           TEXT,
    message        TEXT,
    enabled        INTEGER NOT NULL DEFAULT 1,
    position       INTEGER NOT NULL
);

CREATE INDEX idx_events_guild_position ON events (guild_id, position);

CREATE TABLE accounts (
    id              TEXT PRIMARY KEY,
    discord_user_id TEXT NOT NULL,
    name            TEXT NOT NULL,
    player_id       TEXT NOT NULL UNIQUE,
    kingdom         TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE INDEX idx_accounts_user ON accounts (discord_user_id);

CREATE TABLE gift_codes (
    code          TEXT PRIMARY KEY,
    first_seen_at TEXT NOT NULL,
    last_seen_at  TEXT NOT NULL,
    source        TEXT NOT NULL DEFAULT 'unknown',
    source_url    TEXT,
    status        TEXT NOT NULL DEFAULT 'new'
);

-- One row per (code, account) attempt: redeeming for one account no longer
-- rewrites every stored code.
CREATE TABLE redeem_attempts (
    code         TEXT NOT NULL REFERENCES gift_codes (code) ON DELETE CASCADE,
    player_id    TEXT NOT NULL,
    kingdom      TEXT NOT NULL,
    status       TEXT NOT NULL,
    message      TEXT NOT NULL DEFAULT '',
    attempted_at TEXT NOT NULL,
    PRIMARY KEY (code, player_id, kingdom)
);

CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT
);
