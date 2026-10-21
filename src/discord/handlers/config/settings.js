const { MessageFlags } = require('discord.js');

const { MAX_DIGEST_TIMES, TIME_REGEX } = require('../../../config/constants');
const {
    buildChannelPicker,
    buildCycleWeekPicker,
    buildDefaultLeadPicker,
    buildDigestModal,
    buildLeaderChannelPicker,
    buildLeaderRolePicker,
    buildRolePicker,
    buildStartDatePicker
} = require('../../ui/eventEditor');
const { checkRouting, describeIssue, issueFor } = require('../../permissions');
const { anchorForWeek, formatLongDay, formatWeekSpan, utcDateAfter, utcWeekSpan } = require('../../../lib/time');
const { persistGuildConfig } = require('./persist');

// Appends what is wrong with the setting just made, so a server finds out now
// rather than when a form fails to post at 00:00 a fortnight later.
//
// Setting still succeeds: an admin may reasonably point the bot at a channel and
// grant it access afterwards, and refusing would block that.
function withWarning(content, interaction, config, label) {
    const issue = issueFor(checkRouting(interaction.guild, config), label);
    return issue ? `${content}\n\n${describeIssue(issue)}` : content;
}

const START_OFFSETS = { start_today: 0, start_tomorrow: 1, start_day_after: 2 };
const CYCLE_WEEKS = { cycle_week_1: 1, cycle_week_2: 2, cycle_week_3: 3, cycle_week_4: 4 };

// The three settings the panel calls optional, and so the three that must be
// reversible. Declared once because each needs the same pair of routes — pick a
// value, or go back to the fallback — and two copies of that would be two chances
// for one of them to stay one-way, which is how this was a bug in the first place.
//
// The reminder channel is NOT here: nothing is sent anywhere without it.
const OPTIONAL = [
    {
        field: 'mentionRole',
        kind: 'roleSelect',
        select: 'role_select',
        clear: 'role_clear',
        label: 'Mention role',
        set: id => `✅ Reminders will ping <@&${id}>.`,
        cleared: '✅ Back to pinging `@everyone`.'
    },
    {
        field: 'leaderChannelId',
        kind: 'channelSelect',
        select: 'leader_channel_select',
        clear: 'leader_channel_clear',
        label: 'Officer channel',
        set: id => `✅ Officer channel set to <#${id}>. Leader-only phases go there now.`,
        cleared: '✅ Back to the reminder channel. Leader-only phases post there, marked 🎖️.'
    },
    {
        field: 'leaderRole',
        kind: 'roleSelect',
        select: 'leader_role_select',
        clear: 'leader_role_clear',
        label: 'Leaders role',
        set: id => `✅ Leaders role set to <@&${id}>.`,
        cleared: '✅ Back to pinging whoever members are pinged by.'
    }
];

// Save one optional setting, or clear it, and say which of the two happened —
// because the useful half of the message is what now applies.
async function apply(interaction, ctx, setting, value) {
    const config = await ctx.guildConfigs.load(interaction.guildId);
    // `?? null` rather than undefined, so the config object has one shape however
    // it was set, and the repository's own coalescing is never load-bearing.
    config[setting.field] = value ?? null;
    await persistGuildConfig(ctx, interaction.guildId, config);

    const content = value ? setting.set(value) : setting.cleared;
    return interaction.update({
        content: withWarning(content, interaction, config, setting.label),
        components: []
    });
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
            handle: interaction => interaction.reply(buildCycleWeekPicker(clock()))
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
                const span = utcWeekSpan(clock());
                config.cycleAnchorDate = anchorForWeek(clock(), week);
                await persistGuildConfig(ctx, interaction.guildId, config);

                // Naming the NEXT boundary is the line that catches a week-out
                // mistake: it states the thing the admin actually cared about,
                // in the terms they were thinking in.
                const nextWeek = (week % 4) + 1;
                return interaction.update({
                    content:
                        `✅ **${formatWeekSpan(span)} is week ${week}** of the rotation.\n` +
                        `Week ${nextWeek} begins **${formatLongDay(span.nextStart)}**.`,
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
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildRolePicker(config));
            }
        },
        {
            name: 'settings-leader-channel-picker',
            kind: 'button',
            match: 'set_leader_channel',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildLeaderChannelPicker(config));
            }
        },
        {
            name: 'settings-leader-role-picker',
            kind: 'button',
            match: 'set_leader_role',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildLeaderRolePicker(config));
            }
        },
        ...OPTIONAL.flatMap(setting => [
            {
                name: `settings-${setting.field}-set`,
                kind: setting.kind,
                match: setting.select,
                permission: 'ManageGuild',
                handle: (interaction, ctx) => apply(interaction, ctx, setting, interaction.values[0] ?? null)
            },
            {
                // The button that does the same thing as an empty selection, and the
                // only one anybody finds. Deselecting inside a Discord dropdown is
                // not a discoverable gesture — a reviewer told me so after reading
                // "clear the selection" and still not knowing what to press.
                name: `settings-${setting.field}-clear`,
                kind: 'button',
                match: setting.clear,
                permission: 'ManageGuild',
                handle: (interaction, ctx) => apply(interaction, ctx, setting, null)
            }
        ]),
        {
            name: 'settings-default-lead-picker',
            kind: 'button',
            match: 'set_lead',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildDefaultLeadPicker(config));
            }
        },
        {
            name: 'settings-default-lead-set',
            kind: 'stringSelect',
            match: 'default_lead_select',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.defaultLead = Number(interaction.values[0]);
                await persistGuildConfig(ctx, interaction.guildId, config);

                // Says how many it actually moved, because "default" is easy to
                // read as "only new events".
                const following = (config.events || []).filter(ev => ev.leadOverride == null).length;
                return interaction.update({
                    content:
                        `✅ Reminders now go out ${config.defaultLead} minutes before` +
                        ` — applied to ${following} event(s) that follow the default.`,
                    components: []
                });
            }
        },
        {
            name: 'settings-digest-modal',
            kind: 'button',
            match: 'set_digest',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.showModal(buildDigestModal(config));
            }
        },
        {
            name: 'settings-digest-set',
            kind: 'modal',
            match: 'digest_modal',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const raw = interaction.fields.getTextInputValue('times').trim();

                // Blank turns it off. That is a real choice, not an error: a
                // server may want only the timed reminders.
                if (!raw) {
                    config.digestEnabled = false;
                    await persistGuildConfig(ctx, interaction.guildId, config);
                    return interaction.reply({
                        content: '✅ Daily summary turned off. Timed reminders still send as normal.',
                        flags: MessageFlags.Ephemeral
                    });
                }

                const times = raw
                    .split(',')
                    .map(t => t.trim())
                    .filter(Boolean);
                const bad = times.filter(t => !TIME_REGEX.test(t));
                if (bad.length) {
                    return interaction.reply({
                        content: `❌ Not a time: \`${bad.join('`, `')}\`. Use 24h \`HH:MM\`, comma separated.`,
                        flags: MessageFlags.Ephemeral
                    });
                }
                if (times.length > MAX_DIGEST_TIMES) {
                    return interaction.reply({
                        content: `❌ At most ${MAX_DIGEST_TIMES} summaries a day.`,
                        flags: MessageFlags.Ephemeral
                    });
                }

                config.digestTimes = [...new Set(times)].sort();
                config.digestEnabled = true;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.reply({
                    content: `✅ Daily summary at ${config.digestTimes.join(', ')} UTC.`,
                    flags: MessageFlags.Ephemeral
                });
            }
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
                return interaction.update({
                    content: withWarning('✅ Channel set', interaction, config, 'Reminder channel'),
                    components: []
                });
            }
        },
        {
            name: 'settings-role-set',
            kind: 'roleSelect',
            match: 'role_select',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.mentionRole = interaction.values[0] ?? null;
                await persistGuildConfig(ctx, interaction.guildId, config);

                // The reported bug: the panel promised "defaults to @everyone" and
                // there was no way back to it once a role had been picked.
                const content = config.mentionRole
                    ? `✅ Reminders will ping <@&${config.mentionRole}>.`
                    : '✅ Role cleared. Reminders will ping `@everyone`.';

                return interaction.update({
                    content: withWarning(content, interaction, config, 'Mention role'),
                    components: []
                });
            }
        }
    ];
}

module.exports = { createSettingsRoutes, utcDateAfter };
