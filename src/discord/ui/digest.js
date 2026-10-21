const { EmbedBuilder } = require('discord.js');

const { digestContent } = require('../../domain/digest');

// Render the clock time explicitly in UTC. Discord's <t:...:t> token localizes
// to each viewer's timezone, which would contradict the "(UTC)" labelling; the
// relative token (<t:...:R>) stays, being timezone-independent.
const utcTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
});

const utcDate = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long'
});

// A window says what to DO, because there is no time to give. The action line is
// the whole value of listing it.
const windowLine = ev => `${ev.emoji} **${ev.name}**${ev.message ? `\n> ${ev.message}` : ''}`;

const momentLine = ({ ev, at }) => {
    const unix = Math.floor(at.getTime() / 1000);
    return `${ev.emoji} **${ev.name}** — ${utcTime.format(at)} UTC (<t:${unix}:R>)`;
};

const awaitingLine = ev => `🗳️ **${ev.name}** — still needs a time`;

// A form is machinery, so it is named by what it will ask and when it shows up.
const formLine = ev => `📋 **${ev.name}** — ${ev.time} UTC`;

// The day's agenda for one audience: what is open now, and what is still to come.
//
// Returns null when there is nothing to say, so a quiet day produces silence
// rather than a message reporting that nothing is happening — three of those a
// day is how a channel teaches people to ignore it.
function buildDigest({
    events,
    config,
    now = new Date(),
    audience = 'everyone',
    leaderFallback = false,
    mention = ''
}) {
    const own = digestContent({ events, config, now, audience });
    const spill = leaderFallback ? digestContent({ events, config, now, audience: 'leaders' }) : null;

    if (own.empty && (!spill || spill.empty)) return null;

    // `tomorrow` is only ever set when today has nothing left, so its presence is
    // how this knows it is the evening summary rather than the morning one.
    const done = own.tomorrow ? '\n✅ Nothing left today.' : '';

    const embed = new EmbedBuilder()
        .setTitle(audience === 'leaders' ? '🎖️ Today, for officers' : '📅 Today in the alliance')
        .setDescription(`_${utcDate.format(now)} · all times UTC_${done}`)
        .setColor(audience === 'leaders' ? 0xe67e22 : 0x5865f2);

    if (own.windows.length) {
        embed.addFields({ name: '🔄 Running now', value: own.windows.map(windowLine).join('\n') });
    }
    if (own.moments.length) {
        embed.addFields({ name: '⏰ Still to come today', value: own.moments.map(momentLine).join('\n') });
    }

    // The form is posted in the officer channel, where it will scroll away. Named
    // again here so a question nobody got to stays on screen for the day.
    if (own.forms?.length) {
        embed.addFields({ name: '📋 Form posted today', value: own.forms.map(formLine).join('\n') });
    }

    // Leads with what will simply not happen otherwise. Said every day from the
    // form's arrival to the event itself, so a missed one cannot go quiet.
    if (own.awaiting?.length) {
        embed.addFields({
            name: '🗳️ Waiting on a time from you',
            value:
                own.awaiting.map(ev => `${ev.emoji} **${ev.name}**`).join('\n') +
                '\n_No reminder is sent for these until the time is set._'
        });
    }

    // Always, not only on a quiet day: an officer digest is rarely empty, and a
    // question sprung at 00:00 with nothing having said so is the whole complaint.
    if (own.formsTomorrow?.length) {
        embed.addFields({
            name: '📋 A form arrives tomorrow',
            value: `${own.formsTomorrow.map(formLine).join('\n')}\n_Answer it and members are told straight away._`
        });
    }

    // Today is done, so this is the evening summary: what is coming, while there
    // is still an evening to prepare for it. Only ever present when today has
    // nothing left, so no two summaries in a day say the same thing.
    if (own.tomorrow) {
        embed.addFields({
            name: '🌅 Tomorrow',
            value: [
                ...own.tomorrow.windows.map(windowLine),
                ...own.tomorrow.moments.map(momentLine),
                ...own.tomorrow.awaiting.map(awaitingLine)
            ].join('\n')
        });
    }

    // No officer channel configured, so officer work rides along here rather than
    // going unsaid. Marked, so it is clear who it is for.
    if (spill && !spill.empty) {
        const lines = [
            ...spill.windows.map(windowLine),
            ...spill.moments.map(momentLine),
            ...(spill.forms ?? []).map(formLine),
            ...(spill.awaiting ?? []).map(awaitingLine),
            // The heads-up rides along too. Without an officer channel this is the
            // only place it could be said, and it is the one that has to arrive
            // early to be worth anything.
            ...(spill.formsTomorrow ?? []).map(ev => `📋 **${ev.name}** — form arrives tomorrow, ${ev.time} UTC`),
            ...(spill.tomorrow
                ? [
                      '',
                      '**Tomorrow**',
                      ...spill.tomorrow.windows.map(windowLine),
                      ...spill.tomorrow.moments.map(momentLine)
                  ]
                : [])
        ];
        embed.addFields({ name: '🎖️ For leaders', value: lines.join('\n') });
    }

    // Mentioned, like everything else the bot sends. A summary nobody is told
    // about is a summary nobody reads — and the reason it goes out several times
    // a day is to catch people in different timezones, which only works if it
    // reaches them.
    return { content: mention || undefined, embeds: [embed] };
}

module.exports = { buildDigest, utcTime };
