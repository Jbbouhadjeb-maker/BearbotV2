const { MessageFlags } = require('discord.js');

const { MAX_SANCTUARY_BATTLES, TIME_REGEX } = require('../../../config/constants');
const { findEvent } = require('../../../domain/events');
const { setupSteps } = require('../../../domain/setup');
const { anchorForWeek, utcDateAfter } = require('../../../lib/time');
const { buildPanel } = require('../../ui/panel');
const { buildCountQuestion, buildPromptModal, isVariable } = require('../../ui/prompt');
const { buildStep, buildTimeModal } = require('../../ui/setup');
const { parseCustomId } = require('../../customId');
const { submitTimes } = require('./prompts');
const { checkRouting } = require('../../permissions');
const { persistGuildConfig } = require('./persist');

// The guided flow: answer one thing, the next question replaces the message.
//
// Every answer writes the same field the equivalent /config button writes, and the
// next step is re-derived from the config afterwards — so the flow cannot get out
// of step with the panel, and an admin who abandons it halfway has still saved
// everything they answered.

const START_OFFSETS = { stp_start_today: 0, stp_start_tomorrow: 1, stp_start_day_after: 2 };
const WEEKS = { stp_week_1: 1, stp_week_2: 2, stp_week_3: 3, stp_week_4: 4 };

// A step screen, ready to EDIT an existing message rather than to be sent as a new
// one. `buildStep` marks its payload ephemeral, which only means anything when a
// message is created — whether a message is private is fixed then and cannot be
// changed. Editing is a different endpoint that does not take the flag, so it goes
// rather than being sent somewhere it is at best ignored.
function asEdit({ flags, ...payload }) {
    return flags === MessageFlags.Ephemeral ? payload : { flags, ...payload };
}

// Advances by re-deriving, never by counting: whatever is now outstanding is the
// next question, so answering out of order or twice cannot desynchronise it.
//
// `from` names the step just handled. It is the only thing the flow carries, and it
// exists so the two optional questions are offered once, on the way past the
// channel, without any record of having been skipped. See `sequenceFrom`.
async function advance(interaction, ctx, config, clock, from) {
    await persistGuildConfig(ctx, interaction.guildId, config);
    return interaction.update(buildStep(config, clock(), { from }));
}

function createSetupRoutes({ clock = () => new Date() } = {}) {
    return [
        {
            name: 'setup',
            kind: 'command',
            match: 'setup',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildStep(config, clock()));
            }
        },
        {
            name: 'setup-start',
            kind: 'button',
            match: 'stp_begin',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildStep(config, clock()));
            }
        },
        {
            name: 'setup-channel',
            kind: 'channelSelect',
            match: 'stp_channel',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.channelId = interaction.values[0];
                return advance(interaction, ctx, config, clock, 'channel');
            }
        },
        {
            name: 'setup-rotation',
            kind: 'button',
            match: id => Object.hasOwn(WEEKS, id),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.cycleAnchorDate = anchorForWeek(clock(), WEEKS[interaction.customId]);
                return advance(interaction, ctx, config, clock, 'rotation');
            }
        },
        {
            name: 'setup-start-date',
            kind: 'button',
            match: id => Object.hasOwn(START_OFFSETS, id),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.startDate = utcDateAfter(clock(), START_OFFSETS[interaction.customId]);
                return advance(interaction, ctx, config, clock, 'startDate');
            }
        },
        {
            name: 'setup-time-open',
            kind: 'button',
            match: id => id.startsWith('stp_time_'),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const eventId = interaction.customId.slice('stp_time_'.length);
                const step = setupSteps(config, clock()).find(s => s.eventId === eventId);
                if (!step) return interaction.update(buildStep(config, clock()));
                return interaction.showModal(buildTimeModal(step));
            }
        },
        {
            name: 'setup-time-set',
            kind: 'modal',
            match: id => id.startsWith('stp_timeset_'),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const eventId = interaction.customId.slice('stp_timeset_'.length);
                const ev = findEvent(config, eventId);
                if (!ev) return interaction.update(buildStep(config, clock()));

                const time = interaction.fields.getTextInputValue('time').trim();
                if (!TIME_REGEX.test(time)) {
                    return interaction.reply({
                        content: `❌ \`${time}\` is not a time. Use 24h \`HH:MM\` in UTC, like \`20:00\`.`,
                        flags: MessageFlags.Ephemeral
                    });
                }

                // Giving it a time is what switches it on, exactly as in /config —
                // there is no separate activate step anywhere in the bot.
                Object.assign(ev, { time, timeConfirmed: true, enabled: true });
                return advance(interaction, ctx, config, clock, 'time');
            }
        },
        // The two optional questions. Each advances whether it is answered or
        // skipped, so "optional" is a promise the screen actually keeps.
        {
            name: 'setup-officer-channel',
            kind: 'channelSelect',
            match: 'stp_officer_channel',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.leaderChannelId = interaction.values[0] ?? null;
                return advance(interaction, ctx, config, clock, 'officerChannel');
            }
        },
        {
            name: 'setup-leader-role',
            kind: 'roleSelect',
            match: 'stp_leader_role',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                config.leaderRole = interaction.values[0] ?? null;
                return advance(interaction, ctx, config, clock, 'leaderRole');
            }
        },
        {
            // Skipping saves nothing — it only moves on. The step it skipped rides
            // in the custom ID, which is what makes "offered once" need no state.
            name: 'setup-skip',
            kind: 'button',
            match: id => id.startsWith('stp_skip_'),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const from = interaction.customId.slice('stp_skip_'.length);
                return interaction.update(buildStep(config, clock(), { from }));
            }
        },
        // A form whose day has already gone, answered inside the flow.
        //
        // `stp:form:<id>:<verb>…`, the same colon convention `pmt:` and `evt:` use.
        // These open the very UI the officer form opens and write through the very
        // same function, so a per-occurrence time still has exactly one writer — the
        // only difference is that this one comes back to the flow.
        {
            name: 'setup-form',
            kind: 'button',
            match: id => id.startsWith('stp:form:') && ['open', 'count', 'page'].includes(parseCustomId(id)[3]),
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const [, , eventId, verb, count, page] = parseCustomId(interaction.customId);
                const prompt = findEvent(config, eventId);
                if (!prompt) return interaction.update(buildStep(config, clock()));

                if (verb === 'open') {
                    // A variable form asks how many before it asks when.
                    if (isVariable(prompt)) {
                        return interaction.update(buildCountQuestion(prompt, MAX_SANCTUARY_BATTLES, { inSetup: true }));
                    }
                    return interaction.showModal(buildPromptModal(prompt, config.events, { inSetup: true }));
                }

                if (verb === 'count') {
                    // Saved before the times, so abandoning the second page leaves
                    // the rest visibly outstanding rather than silently missing.
                    //
                    // `quiet` because a modal answers this interaction and a modal
                    // cannot be deferred, so a panel edit here would eat into
                    // Discord's three seconds. See the same call in prompts.js.
                    prompt.expectedCount = Number(count);
                    await persistGuildConfig(ctx, interaction.guildId, config, { quiet: true });
                }

                return interaction.showModal(
                    buildPromptModal(prompt, config.events, {
                        count: Number(count),
                        page: verb === 'page' ? Number(page) : 1,
                        inSetup: true
                    })
                );
            }
        },
        {
            name: 'setup-form-set',
            kind: 'modal',
            match: id => id.startsWith('stp:form:') && parseCustomId(id)[3] === 'set',
            permission: 'ManageGuild',
            // Same work as the officer form's own submission, so the same
            // three-second problem — see prompt-set in prompts.js.
            defer: 'update',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                const [, , eventId, , count, page] = parseCustomId(interaction.customId);
                const prompt = findEvent(config, eventId);
                if (!prompt) return interaction.editReply(asEdit(buildStep(config, clock())));

                const result = await submitTimes(interaction, ctx, prompt, config, {
                    count: Number(count),
                    page: Number(page),
                    inSetup: true
                });
                if (result.invalid) return interaction.followUp(result.invalid);
                if (result.more) return interaction.followUp(result.more);

                // Back into the flow rather than to the officer form's own message,
                // which is the only thing that differs between the two entry points.
                await interaction.editReply(asEdit(buildStep(config, clock(), { from: 'form' })));

                // After the step is rendered, so the flow never waits on a broadcast.
                if (result.announce) await result.announce();
            }
        },
        {
            name: 'setup-open-config',
            kind: 'button',
            match: 'stp_open_config',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.update({
                    ...buildPanel(config, clock(), checkRouting(interaction.guild, config)),
                    flags: MessageFlags.Ephemeral
                });
            }
        }
    ];
}

module.exports = { createSetupRoutes };
