-- Two kinds of phase, and one place to set the lead.
--
-- MOMENTS vs WINDOWS
--
-- "Be online at 20:00" and "vote sometime in the next two days" are not the same
-- kind of thing, and sending them the same way makes one of them a lie. A window
-- has no hour attached; asking an admin to invent one produces a reminder that
-- pretends to be a deadline.
--
-- notify = 'reminder'  a moment. Its own message, N minutes before.
-- notify = 'digest'    a window. Named in the daily digest with its action line,
--                      and never sent on its own.
--
-- Of the nine standard events, 11 phases are moments and 10 are windows. Only
-- three of those moments are times an alliance has to supply — the two Bear Trap
-- runs and Viking. The rest are fixed by the game or decided by a vote.
--
-- THE LEAD
--
-- `lead_override` NULL means "follow the server default", so changing
-- guilds.default_lead moves every event that has not opted out. The backfill
-- below copies each existing event's current lead into its override, which is
-- what keeps every server behaving exactly as it did before this ran.
--
-- events.lead is superseded by lead_override and should be dropped in a later
-- rebuild; it is left in place here because an additive migration is the safe
-- shape to run against a live database.

ALTER TABLE events ADD COLUMN notify TEXT;
ALTER TABLE events ADD COLUMN lead_override INTEGER;

-- Every event that exists today was built by hand, so it is a moment, and its
-- lead was chosen by a person. Both stay exactly as they are.
UPDATE events SET notify = 'reminder' WHERE notify IS NULL;
UPDATE events SET lead_override = lead WHERE lead_override IS NULL;

ALTER TABLE guilds ADD COLUMN default_lead INTEGER NOT NULL DEFAULT 10;

-- JSON array of "HH:MM" UTC. NULL means the built-in three, which are spread
-- across the day because an alliance spans a lot of timezones and one fixed hour
-- always misses somebody.
ALTER TABLE guilds ADD COLUMN digest_times TEXT;
ALTER TABLE guilds ADD COLUMN digest_enabled INTEGER NOT NULL DEFAULT 1;

-- On for servers that arrive from now on, OFF for the ones already here.
--
-- The default and this UPDATE together look like someone changing their mind, so:
-- the summary is three messages a day and one of them pings the mention role. For
-- a new server that is the feature — a window like Swordland voting has no reminder
-- of its own and reaches people only this way. For a server that has been using the
-- bot for hand-built reminders, it is three messages a day it never asked for, and
-- the first it would hear of it is the ping.
--
-- The migration is its own discriminator: every row in `guilds` at this moment
-- predates the feature, and every row inserted later takes the column default. So
-- existing servers opt in through /config → 📅 Daily Summary, and nobody has their
-- channel changed on them by an upgrade.
UPDATE guilds SET digest_enabled = 0;
