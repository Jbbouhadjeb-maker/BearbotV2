const { getGuildConfig } = require('../../domain/guildConfig');

// Per-guild reminder config. Keeps the object shape the handlers and scheduler
// already use: one config object per guild with an ordered `events` array.
function createGuildsRepo(db) {
    const selectGuild = db.prepare('SELECT * FROM guilds WHERE guild_id = ?');
    const selectEvents = db.prepare('SELECT * FROM events WHERE guild_id = ? ORDER BY position');
    const selectGuildIds = db.prepare('SELECT guild_id FROM guilds ORDER BY guild_id');
    const deleteEvents = db.prepare('DELETE FROM events WHERE guild_id = ?');
    const upsertGuild = db.prepare(`
        INSERT INTO guilds (guild_id, channel_id, mention_role_id, start_date, cycle_anchor_date, created_at, updated_at)
        VALUES (@guildId, @channelId, @mentionRole, @startDate, @cycleAnchorDate, @now, @now)
        ON CONFLICT (guild_id) DO UPDATE SET
            channel_id = excluded.channel_id,
            mention_role_id = excluded.mention_role_id,
            start_date = excluded.start_date,
            cycle_anchor_date = excluded.cycle_anchor_date,
            updated_at = excluded.updated_at
    `);
    const insertEvent = db.prepare(`
        INSERT INTO events (id, guild_id, name, emoji, type, time, lead, interval_hours, days, date, message, enabled, position, cycle_weeks, repeat_days, anchor_date)
        VALUES (@id, @guildId, @name, @emoji, @type, @time, @lead, @intervalHours, @days, @date, @message, @enabled, @position, @cycleWeeks, @repeatDays, @anchorDate)
    `);
    const updatePanel = db.prepare(`
        INSERT INTO guilds (guild_id, panel_channel_id, panel_message_id, created_at, updated_at)
        VALUES (@guildId, @channelId, @messageId, @now, @now)
        ON CONFLICT (guild_id) DO UPDATE SET
            panel_channel_id = excluded.panel_channel_id,
            panel_message_id = excluded.panel_message_id,
            updated_at = excluded.updated_at
    `);
    const updateName = db.prepare(`
        INSERT INTO guilds (guild_id, name, name_updated_at, created_at, updated_at)
        VALUES (@guildId, @name, @now, @now, @now)
        ON CONFLICT (guild_id) DO UPDATE SET
            name = excluded.name,
            name_updated_at = excluded.name_updated_at,
            updated_at = excluded.updated_at
    `);

    function rowToEvent(row) {
        return {
            id: row.id,
            name: row.name,
            emoji: row.emoji,
            type: row.type,
            time: row.time,
            lead: row.lead,
            intervalHours: row.interval_hours,
            days: JSON.parse(row.days),
            date: row.date,
            message: row.message,
            enabled: row.enabled === 1,
            cycleWeeks: row.cycle_weeks ? JSON.parse(row.cycle_weeks) : null,
            repeatDays: row.repeat_days,
            anchorDate: row.anchor_date
        };
    }

    const saveAll = db.transaction((guildId, config) => {
        const now = new Date().toISOString();
        upsertGuild.run({
            guildId,
            channelId: config.channelId ?? null,
            mentionRole: config.mentionRole ?? null,
            startDate: config.startDate ?? null,
            cycleAnchorDate: config.cycleAnchorDate ?? null,
            now
        });
        deleteEvents.run(guildId);
        (config.events || []).forEach((event, position) => {
            insertEvent.run({
                id: event.id,
                guildId,
                name: event.name,
                emoji: event.emoji ?? null,
                type: event.type,
                time: event.time,
                lead: event.lead ?? 0,
                intervalHours: event.intervalHours ?? null,
                days: JSON.stringify(event.days ?? []),
                date: event.date ?? null,
                message: event.message ?? null,
                enabled: event.enabled === false ? 0 : 1,
                position,
                cycleWeeks: event.cycleWeeks?.length ? JSON.stringify(event.cycleWeeks) : null,
                repeatDays: event.repeatDays ?? null,
                anchorDate: event.anchorDate ?? null
            });
        });
    });

    // The (migrated) config for one guild; a default one when the guild is unknown.
    // `name` is the Discord server name, null until the bot has seen the server.
    async function load(guildId) {
        const row = selectGuild.get(guildId);
        if (!row) return { ...getGuildConfig({}, guildId), name: null };
        return {
            name: row.name,
            startDate: row.start_date,
            cycleAnchorDate: row.cycle_anchor_date,
            channelId: row.channel_id,
            mentionRole: row.mention_role_id,
            events: selectEvents.all(guildId).map(rowToEvent)
        };
    }

    async function save(guildId, config) {
        saveAll(guildId, config);
    }

    async function listGuildIds() {
        return selectGuildIds.all().map(row => row.guild_id);
    }

    // Where the live /config panel message lives, so it survives a restart.
    async function setPanel(guildId, channelId, messageId) {
        updatePanel.run({ guildId, channelId, messageId, now: new Date().toISOString() });
    }

    async function getPanel(guildId) {
        const row = selectGuild.get(guildId);
        if (!row?.panel_channel_id || !row?.panel_message_id) return null;
        return { channelId: row.panel_channel_id, messageId: row.panel_message_id };
    }

    // The Discord server name, refreshed whenever the bot sees the server.
    // An unchanged name is not rewritten, so a restart with many guilds writes nothing.
    async function setName(guildId, name) {
        if (!name) return false;
        if (selectGuild.get(guildId)?.name === name) return false;
        updateName.run({ guildId, name, now: new Date().toISOString() });
        return true;
    }

    async function getName(guildId) {
        return selectGuild.get(guildId)?.name ?? null;
    }

    return { load, save, listGuildIds, setPanel, getPanel, setName, getName };
}

module.exports = { createGuildsRepo };
