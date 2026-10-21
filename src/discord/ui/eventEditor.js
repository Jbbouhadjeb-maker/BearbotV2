const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelSelectMenuBuilder,
    MessageFlags,
    ModalBuilder,
    RoleSelectMenuBuilder,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');

const {
    DAY_OPTIONS,
    DEFAULT_DIGEST_TIMES,
    DEFAULT_LEAD,
    INTERVAL_OPTIONS,
    LEAD_OPTIONS,
    MAX_DIGEST_TIMES,
    PRESET_EMOJIS,
    TYPE_LABEL,
    TYPE_OPTIONS
} = require('../../config/constants');
const { effectiveLead } = require('../../domain/events');
const { formatWeekSpan, utcWeekSpan } = require('../../lib/time');
const { inputScope } = require('../../domain/catalog');
const { groupEvents, phaseLabel, phaseState } = require('../../domain/eventGroups');
const { phaseFacts } = require('../../domain/phaseFacts');
const { formatEventLine, formatGroupLine } = require('../../domain/messages');
const { buildCustomId } = require('../customId');

// A catalog phase's editor: what the catalog decided, stated rather than offered.
//
// The full editor below was built for hand-made events. Reused for a catalog
// phase it offers nine controls, of which changing the type, the weekday or the
// rotation weeks desyncs the event from the game, the time is overwritten by the
// next officer form, and Delete removes one phase leaving a broken event. Only
// the lead, the message and on/off are genuinely the admin's.
function buildCatalogPhaseEditor(ev, config) {
    const rows = [];

    // A window has no instant and a form is machinery: neither has a lead to set.
    if (ev.notify === 'reminder') {
        const lead = effectiveLead(ev, config);
        rows.push(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(buildCustomId('evt', ev.id, 'lead'))
                    .setPlaceholder(`Reminder: ${lead > 0 ? `${lead} min before` : 'on time'}`)
                    .addOptions(
                        LEAD_OPTIONS.map(n => ({
                            label: n > 0 ? `${n} minutes before` : 'On time (0 min)',
                            value: String(n),
                            default: lead === n
                        }))
                    )
            )
        );
    }

    const btns = new ActionRowBuilder();

    // Only a time the alliance supplies once is typed here. A per-occurrence one
    // belongs to the form, and typing it would be overwritten next occurrence.
    if (inputScope(ev.presetKey, ev.timeSource) === 'setup') {
        btns.addComponents(
            new ButtonBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'nametime'))
                .setLabel(ev.timeConfirmed ? 'Change the time' : 'Set the time')
                .setEmoji('⏰')
                .setStyle(ev.timeConfirmed ? ButtonStyle.Secondary : ButtonStyle.Primary)
        );
    }

    btns.addComponents(
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'message'))
            .setLabel('Wording')
            .setEmoji('💬')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'toggle'))
            .setLabel(ev.enabled === false ? 'Turn on' : 'Turn off')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'done'))
            .setLabel('Done')
            .setEmoji('✅')
            .setStyle(ButtonStyle.Primary)
    );
    rows.push(btns);

    return {
        content: `Editing **${ev.emoji} ${phaseLabel(ev)}**\n${phaseFacts(ev, config)}`,
        components: rows,
        flags: MessageFlags.Ephemeral
    };
}

// Ephemeral per-event editor (select menus + buttons). discord.js modals can only
// hold text inputs, so all the choices live here as follow-up select menus.
function buildEventEditor(ev, config = {}) {
    // A catalog phase gets a narrower editor: most of what follows would break it.
    if (ev.presetKey) return buildCatalogPhaseEditor(ev, config);

    const rows = [];
    const lead = effectiveLead(ev, config);

    rows.push(
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'type'))
                .setPlaceholder(`Type: ${TYPE_LABEL[ev.type]}`)
                .addOptions(
                    TYPE_OPTIONS.map(o => ({
                        label: o.label,
                        value: o.value,
                        description: o.description,
                        emoji: o.emoji,
                        default: o.value === ev.type
                    }))
                )
        )
    );

    rows.push(
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'emoji'))
                .setPlaceholder(`Emoji: ${ev.emoji}`)
                .addOptions(PRESET_EMOJIS.map(e => ({ label: e, value: e, default: e === ev.emoji })))
        )
    );

    rows.push(
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'lead'))
                // The effective lead, which for most events is the server's
                // default — showing the raw field would read "on time" for every
                // seeded event and be wrong about all of them.
                .setPlaceholder(
                    `Lead: ${lead > 0 ? `${lead} min before` : 'on time'}${ev.leadOverride == null ? ' (server default)' : ''}`
                )
                .addOptions(
                    LEAD_OPTIONS.map(n => ({
                        label: n > 0 ? `${n} minutes before` : 'On time (0 min)',
                        value: String(n),
                        default: lead === n
                    }))
                )
        )
    );

    if (ev.type === 'weekly' || ev.type === 'cycle') {
        rows.push(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(buildCustomId('evt', ev.id, 'days'))
                    .setPlaceholder('Pick weekday(s)')
                    .setMinValues(1)
                    .setMaxValues(7)
                    .addOptions(
                        DAY_OPTIONS.map(day => ({
                            label: day.label,
                            value: day.value,
                            default: (ev.days || []).map(String).includes(day.value)
                        }))
                    )
            )
        );
    } else if (ev.type === 'interval') {
        rows.push(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(buildCustomId('evt', ev.id, 'interval'))
                    .setPlaceholder(`Interval: every ${ev.intervalHours || 48}h`)
                    .addOptions(
                        INTERVAL_OPTIONS.map(h => ({
                            label: `Every ${h} hours`,
                            value: String(h),
                            default: Number(ev.intervalHours) === h
                        }))
                    )
            )
        );
    }

    const btns = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'nametime'))
            .setLabel('Name / Time')
            .setEmoji('✏️')
            .setStyle(ButtonStyle.Secondary)
    );
    // One extra button, never two: weekly/interval editors already use all five
    // action rows, and a button row holds five. `once` spends its slot on the date.
    if (ev.type === 'once') {
        btns.addComponents(
            new ButtonBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'setdate'))
                .setLabel('Set Date')
                .setEmoji('📅')
                .setStyle(ButtonStyle.Secondary)
        );
    } else if (ev.type === 'interval') {
        btns.addComponents(
            new ButtonBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'anchor'))
                .setLabel('Start Day')
                .setEmoji('📅')
                .setStyle(ButtonStyle.Secondary)
        );
    } else if (ev.type === 'cycle') {
        btns.addComponents(
            new ButtonBuilder()
                .setCustomId(buildCustomId('evt', ev.id, 'weeks'))
                .setLabel('Weeks')
                .setEmoji('🔄')
                .setStyle(ButtonStyle.Secondary)
        );
    }
    btns.addComponents(
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'toggle'))
            .setLabel(ev.enabled === false ? 'Enable' : 'Disable')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'delete'))
            .setLabel('Delete')
            .setEmoji('🗑️')
            .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
            .setCustomId(buildCustomId('evt', ev.id, 'done'))
            .setLabel('Done')
            .setEmoji('✅')
            .setStyle(ButtonStyle.Primary)
    );
    rows.push(btns);

    const customLine = ev.message ? `\n💬 Custom: ${ev.message}` : '';
    return {
        content: `Editing **${ev.emoji} ${ev.name}**\n${formatEventLine(ev)}${customLine}`,
        components: rows,
        flags: MessageFlags.Ephemeral
    };
}

// Ephemeral select listing events (used by Edit / Remove).
const plain = text => text.replace(/\*\*|_/g, '').slice(0, 100);

// Lists GROUPS, not rows — a catalog event appears once however many phases it
// holds. The value carries which kind it is, because a group is addressed by its
// group id and a hand-built event by its own.
// Offered when the standard events are ALREADY there, where pressing 📚 used to
// dead-end on "already here".
//
// It is the way back out of the catalog, and the reason it exists: adding 9 events
// a server did not build is only a fair offer if declining it later is one press
// too. Two presses in all — this screen is the confirmation, which is why it names
// what goes, what stays, and the times that would be discarded rather than just
// asking "are you sure".
function buildStandardEventsOffer({ presets, answered, mine }) {
    const discards = answered
        ? `\n⚠️ ${answered} of them ${answered === 1 ? 'holds a time your' : 'hold times your'} ` +
          'leaders answered — removing them discards those.'
        : '';
    const keeps = mine
        ? `Your ${mine} own event${mine === 1 ? '' : 's'} stay${mine === 1 ? 's' : ''} exactly as ${mine === 1 ? 'it is' : 'they are'}.`
        : 'You have no events of your own, so this would leave the list empty.';

    return {
        content: `📚 This server has the **${presets}** standard Kingshot events.\n${keeps}${discards}`,
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('evt_seed_remove')
                    .setLabel('Remove the standard events')
                    .setEmoji('🗑️')
                    .setStyle(ButtonStyle.Danger)
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

function buildEventChooser(config, action) {
    const verb = action === 'remove' ? '🗑️ Remove' : '✏️ Edit';
    return {
        content: `${verb} which event?`,
        components: [
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(action === 'remove' ? 'evt_remove_select' : 'evt_edit_select')
                    .setPlaceholder('Select an event')
                    .addOptions(
                        groupEvents(config.events || []).map(group => ({
                            label: group.name.slice(0, 100),
                            value: group.groupId ? `g:${group.groupId}` : `e:${group.rows[0].id}`,
                            description: plain(formatGroupLine(group)),
                            emoji: group.emoji
                        }))
                    )
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

// How each kind of phase presents itself. Only `setup` is Primary, so exactly
// one thing on the screen looks like a job — the others are just states.
const PHASE_MARKER = {
    setup: { emoji: '⏰', style: ButtonStyle.Primary },
    vote: { emoji: '🗳️', style: ButtonStyle.Secondary },
    ready: { emoji: '✅', style: ButtonStyle.Secondary },
    digest: { emoji: '📅', style: ButtonStyle.Secondary },
    off: { emoji: '⏸️', style: ButtonStyle.Secondary }
};

// Ordered by what is owed, not by the catalog's order: whatever wants an answer
// comes first, and the settled phases fall to the bottom.
const STATE_ORDER = ['setup', 'vote', 'ready', 'digest', 'off'];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function phaseCaption(states) {
    const count = state => states.filter(s => s === state).length;
    const lines = [];

    // Phrased without a verb so one phase and several read the same way — no
    // "1 phase need a time".
    if (count('setup')) lines.push(`⏰ ${plural(count('setup'), 'phase')} waiting for a time from you.`);
    if (count('vote')) lines.push(`🗳️ ${plural(count('vote'), 'time')} set by the vote — nothing to do here.`);
    if (count('digest')) lines.push(`📅 ${plural(count('digest'), 'phase')} in the daily summary.`);
    if (count('off')) lines.push(`⏸️ ${plural(count('off'), 'phase')} switched off.`);

    return lines.length ? `\n${lines.join('\n')}` : '';
}

// The phases of one catalog event, each a button opening the normal editor.
function buildGroupEditor(group) {
    const ordered = [...group.rows].sort(
        (a, b) => STATE_ORDER.indexOf(phaseState(a)) - STATE_ORDER.indexOf(phaseState(b))
    );

    const rows = [];
    for (let i = 0; i < ordered.length; i += 5) {
        rows.push(
            new ActionRowBuilder().addComponents(
                ordered.slice(i, i + 5).map(ev => {
                    const { emoji, style } = PHASE_MARKER[phaseState(ev)];
                    return new ButtonBuilder()
                        .setCustomId(buildCustomId('evt', ev.id, 'open'))
                        .setLabel(phaseLabel(ev).slice(0, 80))
                        .setEmoji(emoji)
                        .setStyle(style);
                })
            )
        );
    }

    rows.push(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(buildCustomId('grp', group.groupId, 'toggle'))
                .setLabel(group.enabled ? 'Disable all' : 'Enable all')
                .setEmoji(group.enabled ? '⏸️' : '▶️')
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId(buildCustomId('grp', group.groupId, 'delete'))
                .setLabel('Delete event')
                .setEmoji('🗑️')
                .setStyle(ButtonStyle.Danger)
        )
    );

    return {
        content:
            `${group.emoji} **${group.name}** — ${plural(group.rows.length, 'phase')}` +
            phaseCaption(ordered.map(phaseState)),
        components: rows,
        flags: MessageFlags.Ephemeral
    };
}

// Just the wording, for a catalog phase. Its name, day and time are the
// catalog's or the form's, so offering them would invite breaking the event.
function buildMessageModal(ev) {
    return new ModalBuilder()
        .setCustomId(buildCustomId('evt', ev.id, 'message'))
        .setTitle('What the reminder says')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('message')
                    .setLabel('Wording (blank to use the default)')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(false)
                    .setMaxLength(500)
                    .setValue(ev.message ?? '')
            )
        );
}

// Modal for creating/editing an event's name, time, and optional custom message.
function buildNameTimeModal(customId, ev) {
    const modal = new ModalBuilder().setCustomId(customId).setTitle(ev ? 'Edit Details' : 'New Event');
    modal.addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('name')
                .setLabel('Event name')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setMaxLength(100)
                .setValue(ev ? ev.name : '')
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('time')
                .setLabel('Event time (24h HH:MM, UTC)')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
                .setPlaceholder('16:50')
                .setValue(ev ? ev.time : '')
        ),
        new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId('message')
                .setLabel('Custom message (optional)')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(false)
                .setMaxLength(1000)
                .setPlaceholder('Leave blank for the default reminder')
                .setValue(ev && ev.message ? ev.message : '')
        )
    );
    return modal;
}

function buildOneTimeDateModal(ev) {
    return new ModalBuilder()
        .setCustomId(buildCustomId('evt', ev.id, 'setdate'))
        .setTitle('One-time Date')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('date')
                    .setLabel('Date (YYYY-MM-DD)')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder('2026-07-01')
                    .setValue(ev.date || '')
            )
        );
}

function buildStartDatePicker() {
    return {
        content: 'Choose start date (interval anchor):',
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId('start_today').setLabel('Today').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setCustomId('start_tomorrow').setLabel('Tomorrow').setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId('start_day_after').setLabel('Day After').setStyle(ButtonStyle.Secondary)
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

// Asks where the game's rotation is *now*, rather than when week 1 was: an
// admin installing the bot mid-rotation knows the former and would have to
// count backwards for the latter. The bot does that subtraction instead.
//
// It names the seven days it is asking about, because "this week" alone is
// ambiguous on exactly the day people set this up. Asked on a Sunday evening
// with a new rotation starting tomorrow, an admin reads "right now" as the week
// about to begin while the bot means the one ending today — and the answer lands
// a week out, invisibly, until a reminder fires on the wrong week.
function buildCycleWeekPicker(now = new Date()) {
    const span = utcWeekSpan(now);
    return {
        content:
            `Weeks run **Monday to Sunday**, and this week is **${formatWeekSpan(span)}**.\n` +
            'Which rotation week is **that** week?',
        components: [
            new ActionRowBuilder().addComponents(
                [1, 2, 3, 4].map(week =>
                    new ButtonBuilder()
                        .setCustomId(`cycle_week_${week}`)
                        .setLabel(`Week ${week}`)
                        .setStyle(week === 1 ? ButtonStyle.Success : ButtonStyle.Secondary)
                )
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

// An OPTIONAL setting must be reversible, and these three were not: Discord
// defaults a select to `min_values: 1`, so exactly one choice was required and
// there was no way back to the fallback the panel promised.
//
// `min_values: 0` makes an empty selection submittable, but **that is not the fix
// on its own** — deselecting inside a Discord dropdown is not a gesture anyone
// finds, and a control that needs a sentence of instructions is not a control. So
// each of these also carries an explicit button saying what it goes back to.
//
// The reminder channel's picker and the setup flow's `stp_channel` are deliberately
// NOT like this: with no reminder channel nothing is sent at all, which is why both
// the panel and the guided setup treat it as the first thing that breaks.
const CLEARABLE = 0;

// Says what is set now, so the picker is not a blank box next to a button whose
// effect you have to guess at.
const currently = (value, fallback) => `Currently: ${value ?? `**${fallback}**`}`;

function clearButton(customId, label) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(customId).setLabel(label).setEmoji('↩️').setStyle(ButtonStyle.Secondary)
    );
}

// Where officer-only phases go. Separate custom IDs from the main pickers so a
// mis-click cannot quietly repoint the member channel at the officer one.
function buildLeaderChannelPicker(config = {}) {
    return {
        content:
            'Officer channel — where leader-only phases are posted.\n' +
            currently(config.leaderChannelId && `<#${config.leaderChannelId}>`, 'the reminder channel'),
        components: [
            new ActionRowBuilder().addComponents(
                new ChannelSelectMenuBuilder().setCustomId('leader_channel_select').setMinValues(CLEARABLE)
            ),
            clearButton('leader_channel_clear', 'Use the reminder channel')
        ],
        flags: MessageFlags.Ephemeral
    };
}

function buildLeaderRolePicker(config = {}) {
    return {
        content:
            'Leaders role — pinged for officer-only phases.\n' +
            currently(config.leaderRole && `<@&${config.leaderRole}>`, 'the same as members'),
        components: [
            new ActionRowBuilder().addComponents(
                new RoleSelectMenuBuilder().setCustomId('leader_role_select').setMinValues(CLEARABLE)
            ),
            clearButton('leader_role_clear', 'Ping the same as members')
        ],
        flags: MessageFlags.Ephemeral
    };
}

// How long before an event most reminders go out. An event can still differ, but
// this is the one people change.
function buildDefaultLeadPicker(config = {}) {
    const current = Number(config.defaultLead ?? DEFAULT_LEAD);
    return {
        content: 'How long before an event should reminders go out, by default?',
        components: [
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId('default_lead_select')
                    .setPlaceholder(current > 0 ? `${current} minutes before` : 'On time')
                    .addOptions(
                        LEAD_OPTIONS.map(n => ({
                            label: n > 0 ? `${n} minutes before` : 'On time (0 min)',
                            value: String(n),
                            default: n === current
                        }))
                    )
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

// The daily summary of what is running. Typed rather than picked: the useful
// answer is "whenever most of us are awake", which no fixed menu would cover.
function buildDigestModal(config = {}) {
    const times = (config.digestTimes ?? DEFAULT_DIGEST_TIMES).join(', ');
    return new ModalBuilder()
        .setCustomId('digest_modal')
        .setTitle('Daily summary')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('times')
                    .setLabel(`Times, UTC (max ${MAX_DIGEST_TIMES}, blank = off)`)
                    .setStyle(TextInputStyle.Short)
                    .setRequired(false)
                    .setPlaceholder('08:00, 14:00, 20:00')
                    .setValue(config.digestEnabled === false ? '' : times)
            )
        );
}

// The reminder channel, which is REQUIRED and so deliberately not clearable —
// unlike the three optional pickers above. Nothing is sent anywhere without it.
function buildChannelPicker() {
    return {
        content: 'Where should reminders go?',
        components: [
            new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId('channel_select'))
        ],
        flags: MessageFlags.Ephemeral
    };
}

function buildRolePicker(config = {}) {
    return {
        content: `Who should reminders ping?\n${currently(config.mentionRole && `<@&${config.mentionRole}>`, '@everyone')}`,
        components: [
            new ActionRowBuilder().addComponents(
                new RoleSelectMenuBuilder().setCustomId('role_select').setMinValues(CLEARABLE)
            ),
            clearButton('role_clear', 'Ping @everyone')
        ],
        flags: MessageFlags.Ephemeral
    };
}

// Which weeks of the 4-week rotation a cycle event runs in. A modal rather than
// a select because the editor has no sixth action row to spare.
function buildCycleWeeksModal(ev) {
    return new ModalBuilder()
        .setCustomId(buildCustomId('evt', ev.id, 'weeks'))
        .setTitle('Rotation weeks & length')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('weeks')
                    .setLabel('Weeks of the rotation (1-4)')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder('1,3')
                    .setValue((ev.cycleWeeks || []).join(','))
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('repeat')
                    // Counting the first day, so "3" is three days, not four.
                    .setLabel('How many days in a row? (1 = single day)')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(false)
                    .setPlaceholder('1')
                    .setValue(String(ev.repeatDays || ''))
            )
        );
}

// A per-event anchor, so two interval events in one server can run on different days.
function buildAnchorModal(ev) {
    return new ModalBuilder()
        .setCustomId(buildCustomId('evt', ev.id, 'anchor'))
        .setTitle('Start day for this event')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('anchor')
                    .setLabel('Date (YYYY-MM-DD, blank = server default)')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(false)
                    .setPlaceholder('2026-10-01')
                    .setValue(ev.anchorDate || '')
            )
        );
}

module.exports = {
    buildEventEditor,
    buildEventChooser,
    buildStandardEventsOffer,
    buildGroupEditor,
    buildMessageModal,
    buildNameTimeModal,
    buildOneTimeDateModal,
    buildCycleWeeksModal,
    buildAnchorModal,
    buildStartDatePicker,
    buildCycleWeekPicker,
    buildChannelPicker,
    buildRolePicker,
    buildLeaderChannelPicker,
    buildLeaderRolePicker,
    buildDefaultLeadPicker,
    buildDigestModal
};
