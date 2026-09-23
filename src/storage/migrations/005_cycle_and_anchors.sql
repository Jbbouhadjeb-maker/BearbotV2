-- Scheduling shapes the in-game calendar needs, which the four original
-- recurrence types could not express.
--
-- cycle_weeks   Which weeks of the game's 4-week rotation an event runs in,
--               as a JSON array: [1, 3] for Swordland, [2, 4] for Vikings,
--               [1, 2, 3, 4] for something weekly within the rotation.
-- repeat_days   Fire the same reminder on N consecutive days from each
--               occurrence. Five leader days become one row, not five.
-- anchor_date   A per-event interval anchor. Without it an interval event
--               falls back to the guild's start_date, so existing events are
--               unaffected; with it, two interval events in one server can run
--               from different start days.
--
-- All nullable: every existing row keeps behaving exactly as it does today.

ALTER TABLE events ADD COLUMN cycle_weeks TEXT;
ALTER TABLE events ADD COLUMN repeat_days INTEGER;
ALTER TABLE events ADD COLUMN anchor_date TEXT;

-- The date this server says week 1 of the rotation began. A cycle event cannot
-- be placed without it, the same way an interval event needs a start date.
ALTER TABLE guilds ADD COLUMN cycle_anchor_date TEXT;
