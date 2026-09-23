const { MessageFlags } = require('discord.js');

const { buildChannelPicker, buildRolePicker, buildStartDatePicker } = require('../../ui/eventEditor');
const { persistGuildConfig } = require('./persist');

const START_OFFSETS = { start_today: 0, start_tomorrow: 1, start_day_after: 2 };

// Plain UTC calendar date ("YYYY-MM-DD") `offsetDays` after `now`.
function utcDateAfter(now, offsetDays) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays))
        .toISOString()
        .slice(0, 10);
}

function createSettingsRoutes({ clock = () => new Date() } = {}) {
    return [
        {
            name: 'settings-start-picker',
            kind: 'button',
            match: 'set_start',
            permission: 'ManageGuild',
            handle: interaction => interaction.reply(buildStartDatePicker())
        },
        {
            name: 'settings-start-set',
            kind: 'button',
            match: id => Object.hasOwn(START_OFFSETS, id),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                // Store a plain UTC calendar date ("YYYY-MM-DD"), not an instant. Storing a
                // timestamp made the panel render the day in the viewer's local zone, so a
                // UTC+offset user saw "today" while the stored UTC day was the day before —
                // pushing interval events off their cycle. A date-only value is unambiguous.
                const startDate = utcDateAfter(clock(), START_OFFSETS[interaction.customId]);
                config.startDate = startDate;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({ content: `✅ Start set: ${startDate} (UTC)`, components: [] });
            }
        },
        {
            // "This week is week 1" — the rotation is counted from here, and a
            // date picker would be a worse way to say something that simple.
            name: 'settings-cycle-anchor',
            kind: 'button',
            match: 'set_cycle',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const now = clock();
                // Back up to Monday: rotation weeks are counted in whole weeks,
                // so the anchor is the start of the current one.
                const monday = new Date(
                    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7))
                );
                config.cycleAnchorDate = monday.toISOString().slice(0, 10);
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.reply({
                    content: `✅ This week is now week 1 of the rotation (from ${config.cycleAnchorDate} UTC).`,
                    flags: MessageFlags.Ephemeral
                });
            }
        },
        {
            name: 'settings-channel-picker',
            kind: 'button',
            match: 'set_channel',
            permission: 'ManageGuild',
            handle: interaction => interaction.reply(buildChannelPicker())
        },
        {
            name: 'settings-role-picker',
            kind: 'button',
            match: 'set_role',
            permission: 'ManageGuild',
            handle: interaction => interaction.reply(buildRolePicker())
        },
        {
            name: 'settings-channel-set',
            kind: 'channelSelect',
            match: 'channel_select',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.channelId = interaction.values[0];
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({ content: '✅ Channel set', components: [] });
            }
        },
        {
            name: 'settings-role-set',
            kind: 'roleSelect',
            match: 'role_select',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.mentionRole = interaction.values[0];
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({ content: '✅ Role set', components: [] });
            }
        }
    ];
}

module.exports = { createSettingsRoutes, utcDateAfter };
