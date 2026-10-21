const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelSelectMenuBuilder,
    EmbedBuilder,
    RoleSelectMenuBuilder,
    MessageFlags,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');

const { DEFAULT_DIGEST_TIMES } = require('../../config/constants');
const { countGroups } = require('../../domain/eventGroups');
const { optionalSettings, optionalSteps, setupProgress, setupSteps } = require('../../domain/setup');
const { formatWeekSpan, utcWeekSpan } = require('../../lib/time');

// One question at a time, private to whoever is setting up.
//
// Ephemeral so there is no channel clutter and no half-finished setup left in the
// open, and each answer replaces the message rather than adding to it — so the
// screen only ever holds the thing being asked.

// Progress as boxes rather than a bare fraction: it shows how much is left at a
// glance, which a "2 of 6" does not.
function progress(done, total) {
    return `Step ${done + 1} of ${total} · ${'☑'.repeat(done)}${'☐'.repeat(total - done)}`;
}

const DAY_CHOICES = [
    ['stp_start_today', 'Today'],
    ['stp_start_tomorrow', 'Tomorrow'],
    ['stp_start_day_after', 'Day after']
];

function stepComponents(step) {
    if (step.kind === 'channel') {
        return [
            new ActionRowBuilder().addComponents(
                new ChannelSelectMenuBuilder().setCustomId('stp_channel').setPlaceholder('Pick a channel')
            )
        ];
    }

    if (step.kind === 'rotation') {
        return [
            new ActionRowBuilder().addComponents(
                [1, 2, 3, 4].map(week =>
                    new ButtonBuilder()
                        .setCustomId(`stp_week_${week}`)
                        .setLabel(`Week ${week}`)
                        .setStyle(week === 1 ? ButtonStyle.Success : ButtonStyle.Secondary)
                )
            )
        ];
    }

    if (step.kind === 'startDate') {
        return [
            new ActionRowBuilder().addComponents(
                DAY_CHOICES.map(([id, label]) =>
                    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Secondary)
                )
            )
        ];
    }

    // The two optional ones: a picker, plus a button that says what skipping means.
    // Without the second, "optional" would be a claim the screen does not honour.
    if (step.kind === 'officerChannel') {
        return [
            new ActionRowBuilder().addComponents(
                new ChannelSelectMenuBuilder().setCustomId('stp_officer_channel').setPlaceholder('Pick a channel')
            ),
            skipRow(step, 'No, use the reminder channel')
        ];
    }

    if (step.kind === 'leaderRole') {
        return [
            new ActionRowBuilder().addComponents(
                new RoleSelectMenuBuilder().setCustomId('stp_leader_role').setPlaceholder('Pick a role')
            ),
            skipRow(step, 'No, ping the same as members')
        ];
    }

    // A form whose day has gone. Opens the same thing the officer form opens, so
    // there is one way a per-occurrence time is ever entered.
    if (step.kind === 'form') {
        return [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`stp:form:${step.eventId}:open`)
                    .setLabel('Set the times')
                    .setEmoji('🗳️')
                    .setStyle(ButtonStyle.Primary)
            )
        ];
    }

    // A time needs typing, so the button opens a modal.
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`stp_time_${step.eventId}`)
                .setLabel('Set the time')
                .setEmoji('⏰')
                .setStyle(ButtonStyle.Primary)
        )
    ];
}

// Skipping carries the step it is skipping, so "what comes next" is the entry after
// it — the position rides in the interaction rather than in the database.
const skipRow = (step, label) =>
    new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`stp_skip_${step.key}`)
            .setLabel(label)
            .setEmoji('⏭️')
            .setStyle(ButtonStyle.Secondary)
    );

// Extra context the question needs to be answerable without guessing. The
// rotation week names the seven days it means, because "this week" alone is what
// an admin misreads on exactly the evening they set this up.
function stepDetail(step, now) {
    if (step.kind !== 'rotation') return '';
    return `\nWeeks run **Monday to Sunday**, and this week is **${formatWeekSpan(utcWeekSpan(now))}**.`;
}

// What to show next.
//
// `/setup` and the panel's button (`from` unset) go to the first thing that is
// genuinely BROKEN. The two optional questions are offered on the way PAST the
// channel, not as an answer to "what do I still have to do" — which is also what
// keeps a server that skipped them from being marched through again every time.
//
// Walking from the channel, or from one of the optional steps, offers the rest of
// that block; walking from anything later has already gone by it.
const OPTIONAL_ORDER = ['officerChannel', 'leaderRole'];

function sequenceFrom(config, now, from) {
    const required = setupSteps(config, now);
    if (from === null) return required;

    const later = required.filter(s => s.kind !== 'channel');
    const optional = optionalSteps(config);

    if (from === 'channel') return [...optional, ...later];

    // Matched against the canonical order rather than against what is still unset,
    // so ANSWERING the officer channel still leads to the leaders role — by then it
    // is set, and `optionalSteps` no longer lists it.
    const at = OPTIONAL_ORDER.indexOf(from);
    if (at >= 0) return [...optional.filter(s => OPTIONAL_ORDER.indexOf(s.key) > at), ...later];

    return later;
}

function buildStep(config, now = new Date(), { from = null } = {}) {
    const steps = sequenceFrom(config, now, from);
    if (!steps.length) return buildFinished(config);

    const { total, done } = setupProgress(config, now);
    const [step] = steps;

    const embed = new EmbedBuilder()
        .setTitle(step.title)
        .setColor(0x5865f2)
        .setDescription(`_${progress(done, total)}_${stepDetail(step, now)}\n\n${step.why}`);

    return {
        embeds: [embed],
        components: stepComponents(step),
        flags: MessageFlags.Ephemeral
    };
}

// Says plainly that it is done, and what will now happen — the current panel
// never tells anyone they have finished.
function buildFinished(config) {
    const times = (config.digestTimes ?? DEFAULT_DIGEST_TIMES).join(', ');
    const optional = optionalSettings(config);

    const embed = new EmbedBuilder()
        .setTitle('✅ Setup complete')
        .setColor(0x2ecc71)
        .setDescription(
            'Everything required is answered. Reminders will start arriving, and a summary ' +
                `of each day goes out at **${times} UTC**.\n\n` +
                'Run `/today` to see what is coming, or `/config` to change anything.'
        );

    // No "N forms are waiting for you" field here any more.
    //
    // It existed to hand off the times a mid-week server still owed. Those are now
    // steps in the flow, which means setup CANNOT be finished while one is open —
    // so the field had become unreachable. Checked across every day-of-month and
    // rotation week: 0 of 112 combinations reach "setup complete AND a form still
    // waiting". A field that never renders is worse than no field, because the next
    // person has to work out whether it is dead or merely rare.
    embed.addFields({
        name: '⚙️ Optional, whenever you like',
        value: optional.map(o => `${o.set ? '✅' : '▫️'} **${o.label}** — _${o.hint}_`).join('\n')
    });

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('stp_open_config')
                    .setLabel('Open /config')
                    .setEmoji('⚙️')
                    .setStyle(ButtonStyle.Secondary)
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

function buildTimeModal(step) {
    return new ModalBuilder()
        .setCustomId(`stp_timeset_${step.eventId}`)
        .setTitle(step.title.replace(/^⏰ /, '').slice(0, 45))
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('time')
                    .setLabel('Time in UTC (24h, e.g. 20:00)')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder('20:00')
            )
        );
}

// The confirm before a reset, which is the only thing standing between a misclick
// and an alliance's whole setup.
//
// It lists what goes AND what stays, because the fear that stops people pressing a
// reset is not knowing whether it takes their members' registrations with it.
function buildResetConfirm(config = {}) {
    // Counted in events, not phase rows, because that is the number the panel
    // shows: telling someone "24 rows" when /config says 9 reads as a threat to
    // something they have not got.
    const events = countGroups(config.events || [], config);

    const embed = new EmbedBuilder()
        .setTitle('⚠️ Reset this server?')
        .setColor(0xed4245)
        .setDescription('This cannot be undone. You will be walked through setup again from the first question.')
        .addFields(
            {
                name: '🗑️ Cleared',
                value: [
                    '• Reminder and officer channels, and both roles',
                    '• The rotation week and the Bear Trap start date',
                    `• Every time you have set — all ${events} events are replaced, switched off`,
                    '• Any events you added yourself'
                ].join('\n')
            },
            {
                name: '✅ Kept',
                value: '• Registered player accounts\n• Gift codes and redemption history'
            }
        );

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('cfg_reset_yes')
                    .setLabel('Yes, reset everything')
                    .setEmoji('⚠️')
                    .setStyle(ButtonStyle.Danger),
                new ButtonBuilder().setCustomId('cfg_reset_no').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

module.exports = { buildStep, buildFinished, buildTimeModal, buildResetConfirm, progress };
