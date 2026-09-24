const {
    buildChannelPicker,
    buildCycleWeekPicker,
    buildRolePicker,
    buildStartDatePicker
} = require('../../ui/eventEditor');
const { persistGuildConfig } = require('./persist');

const START_OFFSETS = { start_today: 0, start_tomorrow: 1, start_day_after: 2 };
const CYCLE_WEEKS = { cycle_week_1: 1, cycle_week_2: 2, cycle_week_3: 3, cycle_week_4: 4 };

// The Monday starting the UTC week `now` falls in. Rotation weeks are counted
// in whole weeks, so every anchor is a Monday.
function mondayOf(now) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)));
}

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
            name: 'settings-cycle-picker',
            kind: 'button',
            match: 'set_cycle',
            permission: 'ManageGuild',
            handle: interaction => interaction.reply(buildCycleWeekPicker())
        },
        {
            name: 'settings-cycle-set',
            kind: 'button',
            match: id => Object.hasOwn(CYCLE_WEEKS, id),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                // "This is week N" means week 1 began N-1 weeks before this one.
                // Storing the anchor rather than the current week is what keeps
                // the rotation advancing on its own afterwards.
                const week = CYCLE_WEEKS[interaction.customId];
                const anchor = new Date(mondayOf(clock()).getTime() - (week - 1) * 7 * 86400000);
                config.cycleAnchorDate = anchor.toISOString().slice(0, 10);
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({
                    content: `✅ This week is week ${week} of the rotation (week 1 began ${config.cycleAnchorDate} UTC).`,
                    components: []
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
