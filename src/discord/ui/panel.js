const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');

const { DEFAULT_DIGEST_TIMES, DEFAULT_LEAD, MAX_EVENTS } = require('../../config/constants');
const { groupEvents, isReady } = require('../../domain/eventGroups');
const { setupSteps } = require('../../domain/setup');
const { formatGroupLine } = require('../../domain/messages');
const { currentRotationWeek, rotationWeek } = require('../../domain/schedule');
const { describeIssue, issueFor } = require('../permissions');
const { formatLongDay, formatWeekSpan, startDateParts, utcWeekSpan } = require('../../lib/time');

// Names the days, not just the week number, and says when the next one starts.
//
// The stored anchor used to be the second line, which nobody can check by eye —
// so setting the rotation a week out stayed invisible until a reminder fired on
// the wrong week, a fortnight later. The next boundary is the thing an admin can
// compare against the game in a glance.
function rotationField(anchorDate, now = new Date()) {
    if (!anchorDate) return 'Not set';

    const span = utcWeekSpan(now);
    const asDay = d => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

    // This week through the shared helper, so the panel and the setup flow cannot
    // disagree about which rotation week it is.
    const week = currentRotationWeek({ cycleAnchorDate: anchorDate }, now);
    const next = rotationWeek(asDay(span.nextStart), startDateParts(anchorDate));

    return `**Week ${week}** this week (${formatWeekSpan(span)})\n_week ${next} from ${formatLongDay(span.nextStart)}_`;
}

const digestField = config =>
    config.digestEnabled === false ? 'Off' : `${(config.digestTimes ?? DEFAULT_DIGEST_TIMES).join(', ')} UTC`;

// Waiting groups first: they are the only ones needing action, and burying them
// under a list of working events is how a server ends up silently missing an
// event it thinks is set up.
function eventList(groups, config) {
    if (!groups.length) return '_No events yet. Click **📚 Standard Events** to add the usual ones._';

    // Blocked first, and kept out of every other section. An event missing a
    // rotation week fires zero times however complete it otherwise looks, so
    // listing it as ready is the one thing this screen must not do.
    const blocked = groups.filter(g => g.blockedBy);
    const rest = groups.filter(g => !g.blockedBy);

    const waiting = rest.filter(g => g.needsTime);
    const voted = rest.filter(g => !g.needsTime && g.awaitingVote);
    const ready = rest.filter(isReady);

    const sections = [];

    // A missing channel stops everything, so it is said once rather than against
    // each event in turn.
    if (!config.channelId) {
        sections.push('⚠️ **No channel set** — nothing is sent at all until you pick one below.');
    }

    for (const reason of [...new Set(blocked.map(g => g.blockedBy))]) {
        const named = blocked.filter(g => g.blockedBy === reason);
        sections.push(
            `**⚠️ Blocked — needs the ${reason}**\n${named.map(formatGroupLine).join('\n')}\n` +
                `_These cannot fire until the ${reason} is set._`
        );
    }

    if (waiting.length) sections.push(`**⏰ Needs a time**\n${waiting.map(formatGroupLine).join('\n')}`);
    if (voted.length) sections.push(`**🗳️ Timed by the vote**\n${voted.map(formatGroupLine).join('\n')}`);
    if (ready.length) {
        const header = sections.length ? '**✅ Ready**\n' : '';
        sections.push(header + ready.map(formatGroupLine).join('\n'));
    }
    return sections.join('\n\n');
}

// `issues` comes from checkRouting; callers that have a guild to hand supply it.
// Left empty, the panel renders exactly as it did before this existed.
function buildPanel(config, now = new Date(), issues = []) {
    const groups = groupEvents(config.events || [], config);

    // A setting the bot cannot act on is marked where it is set, so the problem
    // stays on screen rather than being one dismissable message. One marker per
    // field however many things are wrong with it — the detail is below, and a
    // row of ⚠️⚠️ reads as a rendering fault rather than as emphasis.
    const mark = (...labels) => (labels.some(label => issueFor(issues, label)) ? ' ⚠️' : '');
    const warnings = issues.length ? `\n\n${issues.map(describeIssue).join('\n')}` : '';

    // A server using the bot before the Kingshot catalog existed keeps its own
    // reminders and is never seeded — seeding only runs on a join, and only on an
    // empty server. So the catalog is an offer, and this is the only place it is
    // made: the upgrade promises to send them nothing they did not ask for, which
    // rules out announcing itself in their channel.
    //
    // Self-clearing. It is false the moment they accept, and false for a server
    // seeded on join, so nobody who has already decided sees it again and there is
    // no marker to store or reset.
    const offer = (config.events || []).some(ev => ev.presetKey)
        ? ''
        : '\n\n📚 Not using the Kingshot event list — **Standard Events** adds Bear Trap, Swordland ' +
          'and 7 more. A few run at hours the catalog already knows and start sending; the rest wait ' +
          'until you set a time. Your own events stay as they are, and 📚 removes them again.';

    const embed = new EmbedBuilder()
        .setTitle('⚙️ Bot Configuration Panel')
        .setColor(0x5865f2)
        .setDescription(
            `**Events (${groups.length}/${MAX_EVENTS})** · _all times UTC_\n${eventList(groups, config)}${offer}${warnings}`
        )
        .addFields(
            {
                name: `📢 Channel${mark('Reminder channel')}`,
                value: config.channelId ? `<#${config.channelId}>` : 'Not set',
                inline: true
            },
            {
                name: `🏷️ Role${mark('Mention role')}`,
                value: config.mentionRole ? `<@&${config.mentionRole}>` : '@everyone',
                inline: true
            },
            { name: '🔄 Rotation', value: rotationField(config.cycleAnchorDate, now), inline: true },
            { name: '⏱️ Reminder lead', value: `${config.defaultLead ?? DEFAULT_LEAD} min before`, inline: true },
            { name: '📅 Daily summary', value: digestField(config), inline: true },
            {
                name: `🎖️ Officers${mark('Officer channel', 'Leaders role')}`,
                value: config.leaderChannelId ? `<#${config.leaderChannelId}>` : 'Same channel',
                inline: true
            },
            {
                name: '📅 Start Date (interval anchor)',
                value: config.startDate ? `${String(config.startDate).slice(0, 10)} (UTC)` : 'Not set'
            }
        );

    // Offered only while something is genuinely outstanding, and first, because a
    // server with things missing should be pointed at the one screen that asks for
    // them in order rather than left to work out which of twelve buttons matters.
    const outstanding = setupSteps(config, now).length;
    const rows = [];

    if (outstanding) {
        rows.push(
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('stp_begin')
                    .setLabel(`Finish setup — ${outstanding} left`)
                    .setEmoji('▶️')
                    .setStyle(ButtonStyle.Success)
            )
        );
    }

    rows.push(
        ...[
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('evt_add')
                    .setLabel('Add Event')
                    .setEmoji('➕')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('evt_edit')
                    .setLabel('Edit Event')
                    .setEmoji('✏️')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('evt_remove')
                    .setLabel('Remove Event')
                    .setEmoji('🗑️')
                    .setStyle(ButtonStyle.Danger),
                new ButtonBuilder()
                    .setCustomId('evt_seed')
                    .setLabel('Standard Events')
                    .setEmoji('📚')
                    .setStyle(ButtonStyle.Secondary)
            ),
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('set_channel')
                    .setLabel('Channel')
                    .setEmoji('📢')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_role')
                    .setLabel('Role')
                    .setEmoji('🏷️')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_start')
                    .setLabel('Start Date')
                    .setEmoji('📅')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_cycle')
                    .setLabel('Rotation Week')
                    .setEmoji('🔄')
                    .setStyle(ButtonStyle.Secondary)
            ),
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('set_digest')
                    .setLabel('Daily Summary')
                    .setEmoji('📅')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_lead')
                    .setLabel('Reminder Lead')
                    .setEmoji('⏱️')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_leader_channel')
                    .setLabel('Officer Channel')
                    .setEmoji('🎖️')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_leader_role')
                    .setLabel('Leaders Role')
                    .setEmoji('🎖️')
                    .setStyle(ButtonStyle.Secondary)
            )
        ]
    );

    // Its own row, last. Destructive, so it must not sit a thumb's width from
    // "Leaders Role" — and findable, because a reset people cannot find is a reset
    // they do by editing the database.
    rows.push(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('cfg_reset')
                .setLabel('Reset server')
                .setEmoji('⚠️')
                .setStyle(ButtonStyle.Danger)
        )
    );

    return { embeds: [embed], components: rows };
}

module.exports = { buildPanel };
