const { MessageFlags } = require('discord.js');

const { DATE_REGEX, MAX_EVENTS, TIME_REGEX } = require('../../../config/constants');
const { findEvent, newEvent } = require('../../../domain/events');
const { buildCustomId, parseCustomId } = require('../../customId');
const {
    buildAnchorModal,
    buildCycleWeeksModal,
    buildEventChooser,
    buildEventEditor,
    buildNameTimeModal,
    buildOneTimeDateModal
} = require('../../ui/eventEditor');
const { persistGuildConfig } = require('./persist');

const EVENT_GONE = '⚠️ That event no longer exists.';

function limitReached() {
    return { content: `❌ Limit reached (${MAX_EVENTS} events).`, flags: MessageFlags.Ephemeral };
}

// Loads the guild config and the event addressed by an "evt:<id>:<action>" custom ID.
async function loadEvent(interaction, ctx) {
    const [, evId, action] = parseCustomId(interaction.customId);
    const config = await ctx.guildConfigs.load(interaction.guildId);
    return { config, ev: findEvent(config, evId), evId, action };
}

const routes = [
    {
        name: 'event-add',
        kind: 'button',
        match: 'evt_add',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            if (config.events.length >= MAX_EVENTS) return interaction.reply(limitReached());
            return interaction.showModal(buildNameTimeModal('evt_addmodal'));
        }
    },
    {
        name: 'event-choose',
        kind: 'button',
        match: id => id === 'evt_edit' || id === 'evt_remove',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            if (!config.events.length) {
                return interaction.reply({
                    content: 'No events yet. Use **➕ Add Event** first.',
                    flags: MessageFlags.Ephemeral
                });
            }
            return interaction.reply(
                buildEventChooser(config, interaction.customId === 'evt_remove' ? 'remove' : 'edit')
            );
        }
    },
    {
        name: 'event-button',
        kind: 'button',
        match: id => id.startsWith('evt:'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const { config, ev, evId, action } = await loadEvent(interaction, ctx);
            if (!ev) return interaction.update({ content: EVENT_GONE, components: [] });

            if (action === 'nametime') {
                return interaction.showModal(buildNameTimeModal(buildCustomId('evt', evId, 'nametime'), ev));
            }
            if (action === 'setdate') {
                return interaction.showModal(buildOneTimeDateModal(ev));
            }
            if (action === 'weeks') {
                return interaction.showModal(buildCycleWeeksModal(ev));
            }
            if (action === 'anchor') {
                return interaction.showModal(buildAnchorModal(ev));
            }
            if (action === 'toggle') {
                ev.enabled = ev.enabled === false;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev));
            }
            if (action === 'delete') {
                config.events = config.events.filter(e => e.id !== evId);
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({ content: `🗑️ Deleted **${ev.name}**.`, components: [] });
            }
            if (action === 'done') {
                return interaction.update({ content: `✅ Saved **${ev.emoji} ${ev.name}**.`, components: [] });
            }
        }
    },
    {
        name: 'event-edit-select',
        kind: 'stringSelect',
        match: 'evt_edit_select',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const ev = findEvent(config, interaction.values[0]);
            if (!ev) return interaction.update({ content: EVENT_GONE, components: [] });
            return interaction.update(buildEventEditor(ev));
        }
    },
    {
        name: 'event-remove-select',
        kind: 'stringSelect',
        match: 'evt_remove_select',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const ev = findEvent(config, interaction.values[0]);
            if (!ev) return interaction.update({ content: EVENT_GONE, components: [] });
            config.events = config.events.filter(e => e.id !== ev.id);
            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.update({ content: `🗑️ Removed **${ev.name}**.`, components: [] });
        }
    },
    {
        name: 'event-field-select',
        kind: 'stringSelect',
        match: id => id.startsWith('evt:'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const { config, ev, action: field } = await loadEvent(interaction, ctx);
            if (!ev) return interaction.update({ content: EVENT_GONE, components: [] });

            const values = interaction.values;
            if (field === 'type') ev.type = values[0];
            else if (field === 'emoji') ev.emoji = values[0];
            else if (field === 'lead') ev.lead = Number(values[0]);
            else if (field === 'days') ev.days = values.map(Number).sort((a, b) => a - b);
            else if (field === 'interval') ev.intervalHours = Number(values[0]);

            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.update(buildEventEditor(ev));
        }
    },
    {
        name: 'event-add-modal',
        kind: 'modal',
        match: 'evt_addmodal',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const name = interaction.fields.getTextInputValue('name').trim();
            const time = interaction.fields.getTextInputValue('time').trim();
            const message = interaction.fields.getTextInputValue('message').trim();
            if (!TIME_REGEX.test(time)) {
                return interaction.reply({
                    content: `❌ Invalid time \`${time}\`. Use 24h \`HH:MM\` (e.g. \`16:50\`).`,
                    flags: MessageFlags.Ephemeral
                });
            }
            if (config.events.length >= MAX_EVENTS) return interaction.reply(limitReached());

            const ev = newEvent({ name: name || 'New Event', time, message: message || null });
            config.events.push(ev);
            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.reply(buildEventEditor(ev));
        }
    },
    {
        name: 'event-modal',
        kind: 'modal',
        match: id => id.startsWith('evt:'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const { config, ev, action: field } = await loadEvent(interaction, ctx);
            if (!ev) return interaction.reply({ content: EVENT_GONE, flags: MessageFlags.Ephemeral });

            if (field === 'nametime') {
                const name = interaction.fields.getTextInputValue('name').trim();
                const time = interaction.fields.getTextInputValue('time').trim();
                const message = interaction.fields.getTextInputValue('message').trim();
                if (!TIME_REGEX.test(time)) {
                    return interaction.reply({
                        content: `❌ Invalid time \`${time}\`. Use 24h \`HH:MM\`.`,
                        flags: MessageFlags.Ephemeral
                    });
                }
                ev.name = name || ev.name;
                ev.time = time;
                ev.message = message || null;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev));
            }

            if (field === 'setdate') {
                const date = interaction.fields.getTextInputValue('date').trim();
                if (!DATE_REGEX.test(date) || isNaN(Date.parse(date))) {
                    return interaction.reply({
                        content: `❌ Invalid date \`${date}\`. Use \`YYYY-MM-DD\`.`,
                        flags: MessageFlags.Ephemeral
                    });
                }
                ev.date = date;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev));
            }

            if (field === 'weeks') {
                const raw = interaction.fields.getTextInputValue('weeks').trim();
                const weeks = [
                    ...new Set(
                        raw
                            .split(/[,\s]+/)
                            .filter(Boolean)
                            .map(Number)
                    )
                ].sort();
                if (!weeks.length || weeks.some(w => !Number.isInteger(w) || w < 1 || w > 4)) {
                    return interaction.reply({
                        content: `❌ Weeks must be numbers from 1 to 4, e.g. \`1,3\`.`,
                        flags: MessageFlags.Ephemeral
                    });
                }

                const repeatRaw = interaction.fields.getTextInputValue('repeat').trim();
                const repeat = repeatRaw ? Number(repeatRaw) : 1;
                if (!Number.isInteger(repeat) || repeat < 1 || repeat > 7) {
                    return interaction.reply({
                        content: `❌ Repeat must be a whole number of days from 1 to 7.`,
                        flags: MessageFlags.Ephemeral
                    });
                }

                ev.cycleWeeks = weeks;
                ev.repeatDays = repeat > 1 ? repeat : null;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev));
            }

            if (field === 'anchor') {
                const anchor = interaction.fields.getTextInputValue('anchor').trim();
                if (anchor && (!DATE_REGEX.test(anchor) || isNaN(Date.parse(anchor)))) {
                    return interaction.reply({
                        content: `❌ Invalid date \`${anchor}\`. Use \`YYYY-MM-DD\`, or leave it blank for the server default.`,
                        flags: MessageFlags.Ephemeral
                    });
                }
                ev.anchorDate = anchor || null;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev));
            }
        }
    }
];

module.exports = { routes };
