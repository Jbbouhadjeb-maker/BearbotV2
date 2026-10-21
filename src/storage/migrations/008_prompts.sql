-- Phases that ask a question instead of making a statement.
--
-- Some times only a leader knows, and only on the day: which hour the alliance
-- voted for the Swordland legions, when the Sanctuary rally is. Nobody can
-- answer those at setup, so the bot asks at the moment they can be answered — a
-- form in the officer channel, whose answer schedules the battle and tells the
-- members.
--
-- collects      The input keys this form asks for, as a JSON array. Only a
--               `notify = 'prompt'` phase has any.
-- time_set_by   The Discord user who last answered, so a wrong time has an
--               author rather than appearing from nowhere.
--
-- HOW AN ANSWER IS STORED, AND WHY THERE IS NO TABLE FOR IT
--
-- The answer is written straight onto the phase it times — `time`,
-- `time_confirmed`, `enabled` — and the prompt RESETS those phases to dormant
-- when it fires for a new occurrence. That is what stops last cycle's time
-- firing this cycle.
--
-- The alternative, a table of answers keyed by occurrence, would mean the
-- scheduler consulting a store to find out when something is. Keeping the time
-- on the row leaves domain/schedule.js a pure function of the config it is
-- handed, which is the property every scheduling test relies on.

ALTER TABLE events ADD COLUMN collects TEXT;
ALTER TABLE events ADD COLUMN time_set_by TEXT;
