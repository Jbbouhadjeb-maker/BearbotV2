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
    INTERVAL_OPTIONS,
    LEAD_OPTIONS,
    PRESET_EMOJIS,
    TYPE_LABEL,
    TYPE_OPTIONS
} = require('../../config/constants');
const { formatEventLine } = require('../../domain/messages');
const { buildCustomId } = require('../customId');

// Ephemeral per-event editor (select menus + buttons). discord.js modals can only
// hold text inputs, so all the choices live here as follow-up select menus.
function buildEventEditor(ev) {
    const rows = [];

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
                .setPlaceholder(`Lead: ${Number(ev.lead) > 0 ? ev.lead + ' min before' : 'on time'}`)
                .addOptions(
                    LEAD_OPTIONS.map(n => ({
                        label: n > 0 ? `${n} minutes before` : 'On time (0 min)',
                        value: String(n),
                        default: Number(ev.lead) === n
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
                        config.events.map(ev => ({
                            label: ev.name.slice(0, 100),
                            value: ev.id,
                            description: formatEventLine(ev)
                                .replace(/\*\*|_/g, '')
                                .slice(0, 100),
                            emoji: ev.emoji
                        }))
                    )
            )
        ],
        flags: MessageFlags.Ephemeral
    };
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
function buildCycleWeekPicker() {
    return {
        content: 'Which week of the rotation is the game in **right now**?',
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

function buildChannelPicker() {
    return {
        content: 'Select channel:',
        components: [
            new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId('channel_select'))
        ],
        flags: MessageFlags.Ephemeral
    };
}

function buildRolePicker() {
    return {
        content: 'Select role:',
        components: [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId('role_select'))],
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
    buildNameTimeModal,
    buildOneTimeDateModal,
    buildCycleWeeksModal,
    buildAnchorModal,
    buildStartDatePicker,
    buildCycleWeekPicker,
    buildChannelPicker,
    buildRolePicker
};
