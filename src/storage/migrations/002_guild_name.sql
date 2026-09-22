-- Remember each server's name, so rows are readable without looking up snowflakes.
-- Nullable on purpose: the JSON files never had names, so imported rows stay empty
-- until the bot connects and sees the server for itself.

ALTER TABLE guilds ADD COLUMN name TEXT;
ALTER TABLE guilds ADD COLUMN name_updated_at TEXT;
