-- A phase timed relative to another phase's answer.
--
-- Sanctuary's reward window opens 30 minutes after the battle, and the battle
-- time is decided week to week by the alliance. So the rewards phase has no hour
-- of its own and cannot be given one: it is whatever leaders entered, plus 30
-- minutes.
--
-- time_offset  Minutes to add to the time supplied by `time_source`. NULL or 0
--              means "the same time", which is every other phase.
--
-- Applied once, when the form is answered, so the stored `time` is the real
-- instant and domain/schedule.js stays a pure function of the row in front of
-- it. The alternative — resolving the offset at fire time — would mean the
-- scheduler consulting one event to find out when another one is.

ALTER TABLE events ADD COLUMN time_offset INTEGER;
