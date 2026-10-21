const { MessageFlags } = require('discord.js');

const { DATE_REGEX, MAX_EVENTS, TIME_REGEX } = require('../../../config/constants');
const { expandSeedSet } = require('../../../domain/catalog');
const { findEvent, newEvent } = require('../../../domain/events');
const { countGroups, groupEvents, rowsInGroup } = require('../../../domain/eventGroups');
const { buildCustomId, parseCustomId } = require('../../customId');
const {
    buildAnchorModal,
    buildCycleWeeksModal,
    buildEventChooser,
    buildEventEditor,
    buildGroupEditor,
    buildMessageModal,
    buildNameTimeModal,
    buildOneTimeDateModal,
    buildStandardEventsOffer
} = require('../../ui/eventEditor');
const { persistGuildConfig } = require('./persist');

const EVENT_GONE = '⚠️ That event no longer exists.';

function limitReached() {
    return { content: `❌ Limit reached (${MAX_EVENTS} events).`, flags: MessageFlags.Ephemeral };
}

// A catalog row carries the preset it came from; a hand-built one does not. That
// is the line between what this bot suggested and what the alliance built itself,
// and it is the only thing separating the two here.
//
// Truthy rather than `!= null`: the column reads back as NULL from SQLite and as
// undefined through the in-memory store.
const fromCatalog = ev => Boolean(ev.presetKey);

// Which of a server's catalog events hold a time a PERSON supplied.
//
// Not `timeConfirmed`, and not `enabled`: 16 of the 33 seeded rows arrive with both
// already set, because the catalog knows those hours — so either would report eight
// of nine on a server that has answered nothing. Not `timeSetBy` either, which only
// the officer form stamps, missing every time entered through guided setup.
//
// What is left is the phases the catalog ships UNCONFIRMED — the per-occurrence ones
// nobody but the alliance can fill in. One of those now confirmed is work, and work
// is what a removal would discard.
function answeredByHand(events) {
    const unset = new Set(
        expandSeedSet()
            .filter(row => !row.timeConfirmed)
            .map(row => `${row.presetKey}|${row.phaseKey}`)
    );
    return events.filter(ev => ev.timeConfirmed && unset.has(`${ev.presetKey}|${ev.phaseKey}`));
}

// Adds the standard events a server does not already have. Safe to press twice:
// presets already present are skipped, so it tops up rather than duplicating.
function seedReply(added, skipped) {
    if (!added) {
        return {
            content: `✅ All ${skipped} standard events are already here.`,
            flags: MessageFlags.Ephemeral
        };
    }
    const also = skipped ? ` ${skipped} were already here.` : '';
    return {
        content:
            `📚 Added **${added}** standard event${added === 1 ? '' : 's'}.${also}\n` +
            `**${liveOnArrival()}** run at hours the catalog already knows and will start sending — ` +
            'check them with **✏️ Edit Event** if those are not your times. ' +
            'The rest stay off until you give them one.',
        flags: MessageFlags.Ephemeral
    };
}

// How many of the standard events are LIVE the moment they are added.
//
// Not all of them are dormant, which the wording above used to promise: the catalog
// knows King's Castle is at 12:00, so that phase arrives enabled and confirmed and
// the next tick will send it. Saying "nothing will be sent before then" was simply
// untrue, and an admin who trusted it would get reminders they had not chosen.
//
// Derived rather than written down, so it cannot drift as the catalog changes.
const liveOnArrival = () => countGroups(expandSeedSet().filter(ev => ev.enabled && ev.notify === 'reminder'));

// Chooser values are "g:<groupId>" for a catalog event and "e:<eventId>" for a
// hand-built one, because the two are addressed differently.
function splitChoice(value) {
    const i = String(value).indexOf(':');
    return i < 0 ? ['e', value] : [value.slice(0, i), value.slice(i + 1)];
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
            if (countGroups(config.events) >= MAX_EVENTS) return interaction.reply(limitReached());
            return interaction.showModal(buildNameTimeModal('evt_addmodal'));
        }
    },
    {
        name: 'event-seed',
        kind: 'button',
        match: 'evt_seed',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const rows = expandSeedSet(config.events);

            const before = countGroups(config.events);
            const presets = new Set(rows.map(ev => ev.presetKey));
            const skipped = new Set(config.events.map(ev => ev.presetKey).filter(Boolean)).size;

            // Nothing left to add means they already said yes, so the useful thing
            // to offer is the way back rather than a dead end reading "already here".
            if (!presets.size && skipped) {
                const theirs = config.events.filter(ev => !fromCatalog(ev));
                return interaction.reply(
                    buildStandardEventsOffer({
                        presets: skipped,
                        answered: countGroups(answeredByHand(config.events)),
                        mine: countGroups(theirs)
                    })
                );
            }

            if (before + presets.size > MAX_EVENTS) {
                return interaction.reply({
                    content:
                        `❌ That would need ${before + presets.size} of ${MAX_EVENTS} event slots. ` +
                        'Remove a few events first.',
                    flags: MessageFlags.Ephemeral
                });
            }

            config.events.push(...rows);
            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.reply(seedReply(presets.size, skipped));
        }
    },
    {
        name: 'event-seed-remove',
        kind: 'button',
        match: 'evt_seed_remove',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const removed = countGroups(config.events.filter(fromCatalog));

            // Only what the catalog put there. A hand-built event has no preset, so
            // this cannot touch work the alliance did itself — which is the promise
            // that makes trying the standard events safe in the first place.
            config.events = config.events.filter(ev => !fromCatalog(ev));
            await persistGuildConfig(ctx, interaction.guildId, config);

            return interaction.update({
                content:
                    `🗑️ Removed **${removed}** standard event${removed === 1 ? '' : 's'}. ` +
                    'Your own events are untouched — press **📚 Standard Events** to add them back.',
                components: []
            });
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

            // One phase, opened from its group.
            if (action === 'open') return interaction.update(buildEventEditor(ev, config));

            if (action === 'nametime') {
                return interaction.showModal(buildNameTimeModal(buildCustomId('evt', evId, 'nametime'), ev));
            }
            if (action === 'setdate') {
                return interaction.showModal(buildOneTimeDateModal(ev));
            }
            if (action === 'weeks') {
                return interaction.showModal(buildCycleWeeksModal(ev));
            }
            if (action === 'message') {
                return interaction.showModal(buildMessageModal(ev));
            }
            if (action === 'anchor') {
                return interaction.showModal(buildAnchorModal(ev));
            }
            if (action === 'toggle') {
                ev.enabled = ev.enabled === false;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev, config));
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
            const [kind, id] = splitChoice(interaction.values[0]);

            if (kind === 'g') {
                const group = groupEvents(config.events).find(g => g.groupId === id);
                if (!group) return interaction.update({ content: EVENT_GONE, components: [] });
                return interaction.update(buildGroupEditor(group));
            }

            const ev = findEvent(config, id);
            if (!ev) return interaction.update({ content: EVENT_GONE, components: [] });
            return interaction.update(buildEventEditor(ev, config));
        }
    },
    {
        name: 'event-remove-select',
        kind: 'stringSelect',
        match: 'evt_remove_select',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const [kind, id] = splitChoice(interaction.values[0]);

            // Removing a catalog event removes all its phases: it is one event to
            // the person who added it, so it is one event to delete.
            if (kind === 'g') {
                const rows = rowsInGroup(config.events, id);
                if (!rows.length) return interaction.update({ content: EVENT_GONE, components: [] });
                const name = groupEvents(rows)[0].name;
                config.events = config.events.filter(e => e.groupId !== id);
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({
                    content: `🗑️ Removed **${name}** and its ${rows.length} phases.`,
                    components: []
                });
            }

            const ev = findEvent(config, id);
            if (!ev) return interaction.update({ content: EVENT_GONE, components: [] });
            config.events = config.events.filter(e => e.id !== ev.id);
            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.update({ content: `🗑️ Removed **${ev.name}**.`, components: [] });
        }
    },
    {
        name: 'group-button',
        kind: 'button',
        match: id => id.startsWith('grp:'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const [, groupId, action] = parseCustomId(interaction.customId);
            const config = await ctx.guildConfigs.load(interaction.guildId);
            const rows = rowsInGroup(config.events, groupId);
            if (!rows.length) return interaction.update({ content: EVENT_GONE, components: [] });

            const group = groupEvents(rows)[0];

            if (action === 'delete') {
                config.events = config.events.filter(e => e.groupId !== groupId);
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update({
                    content: `🗑️ Deleted **${group.name}** and its ${rows.length} phases.`,
                    components: []
                });
            }

            if (action === 'toggle') {
                const turningOn = !group.enabled;
                // Turning a group on cannot wake a phase nobody has timed yet —
                // that is the guarantee seeding rests on.
                for (const ev of rows) {
                    ev.enabled = turningOn ? ev.timeConfirmed !== false : false;
                }
                await persistGuildConfig(ctx, interaction.guildId, config);

                const fresh = groupEvents(rowsInGroup(config.events, groupId))[0];
                const held = turningOn && fresh.needsTime ? ` (${fresh.needsTime} still need a time)` : '';
                return interaction.update({
                    ...buildGroupEditor(fresh),
                    content: `${turningOn ? '▶️ Enabled' : '⏸️ Disabled'} **${group.name}**${held}`
                });
            }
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
            // Choosing a lead here is choosing it for this event, so it stops
            // following the server default from now on.
            else if (field === 'lead') ev.leadOverride = Number(values[0]);
            else if (field === 'days') ev.days = values.map(Number).sort((a, b) => a - b);
            else if (field === 'interval') ev.intervalHours = Number(values[0]);

            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.update(buildEventEditor(ev, config));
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
            if (countGroups(config.events) >= MAX_EVENTS) return interaction.reply(limitReached());

            const ev = newEvent({ name: name || 'New Event', time, message: message || null });
            config.events.push(ev);
            await persistGuildConfig(ctx, interaction.guildId, config);
            return interaction.reply(buildEventEditor(ev, config));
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

                // Giving a dormant phase a time IS the act of turning it on.
                // Asking someone to then find a separate enable button would be
                // a second step with no decision in it.
                const woken = ev.timeConfirmed === false;
                if (woken) {
                    ev.timeConfirmed = true;
                    ev.enabled = true;
                }

                await persistGuildConfig(ctx, interaction.guildId, config);
                const editor = buildEventEditor(ev, config);
                return interaction.update(
                    woken ? { ...editor, content: `▶️ **${ev.name}** is on, ${time} UTC.` } : editor
                );
            }

            if (field === 'message') {
                const message = interaction.fields.getTextInputValue('message').trim();
                ev.message = message || null;
                await persistGuildConfig(ctx, interaction.guildId, config);
                return interaction.update(buildEventEditor(ev, config));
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
                return interaction.update(buildEventEditor(ev, config));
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
                return interaction.update(buildEventEditor(ev, config));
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
                return interaction.update(buildEventEditor(ev, config));
            }
        }
    }
];

module.exports = { routes };
