-- Events that come from the catalog rather than being hand-built.
--
-- A catalog entry expands into one row per phase — Swordland is four — and those
-- rows have to be recognisable as one thing afterwards, so the panel can list
-- "Swordland Showdown" once and enable, disable or delete it as a unit.
--
-- preset_key      Which catalog entry this row came from. NULL for a hand-built
--                 event, which is what every existing row is.
-- phase_key       Which phase within that entry (vote, registration, battle…).
-- group_id        Ties one preset's rows together. A hand-built event has none
--                 and is treated as a group of one, so nothing about existing
--                 servers changes shape.
-- audience        'leaders' routes to the officer role and channel; NULL means
--                 everyone, which is how every existing row behaves.
-- time_source     The per-occurrence input this phase takes its time from, e.g.
--                 `legion_1_time`. Set at seed time; filled in a later PR.
-- time_confirmed  0 while the alliance has not yet said what time this runs.
--
-- Seeded events arrive DORMANT: enabled = 0 and time_confirmed = 0. Nothing is
-- ever sent at a guessed time — the same call Phase 3 made when it chose to
-- record a missed reminder rather than deliver a late one.
--
-- Defaulting time_confirmed to 1 is what leaves existing events alone: they are
-- all already timed, by definition, because a human typed the time in.

ALTER TABLE events ADD COLUMN preset_key TEXT;
ALTER TABLE events ADD COLUMN phase_key TEXT;
ALTER TABLE events ADD COLUMN group_id TEXT;
ALTER TABLE events ADD COLUMN audience TEXT;
ALTER TABLE events ADD COLUMN time_source TEXT;
ALTER TABLE events ADD COLUMN time_confirmed INTEGER NOT NULL DEFAULT 1;

-- The panel groups by this on every render.
CREATE INDEX idx_events_group ON events (guild_id, group_id);

-- Where leader-only phases go. Both optional: with neither set, a leader phase
-- falls back to the normal mention and channel, so nothing goes silent on a
-- server that has not configured them.
ALTER TABLE guilds ADD COLUMN leader_role_id TEXT;
ALTER TABLE guilds ADD COLUMN leader_channel_id TEXT;
