const { EmbedBuilder } = require('discord.js');

const { dayContent, startOfUtcDay } = require('../../domain/digest');
const { effectiveLead } = require('../../domain/events');

// "What is going on?", on demand.
//
// Built on the same dayContent the daily summary uses, for today and for
// tomorrow. It used to assemble its own list from firesInRange, and drifted:
// tomorrow's all-day phases were invisible, officer forms were listed to members
// as 00:00 appointments, and leader-only tasks were shown to everyone. All three
// were already handled in domain/digest.js — /today simply never inherited them.
//
// One source for "what is happening", so the pushed summary and the on-demand
// answer cannot tell different stories.

const DAY_MS = 86400000;

// Render the clock time explicitly in UTC. Discord's <t:...:t> token would
// localize to each viewer's timezone, contradicting the "(UTC)" labelling; the
// relative (<t:...:R>) token stays since it is timezone-independent.
const utcTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
});

// A window has no instant to show, so it says what to do instead — the action
// line is the whole reason it is listed.
const windowLine = ev => `${ev.emoji} **${ev.name}**`;

// The event time, not the ping time: someone running this wants to know when the
// Bear Trap is, not when the bot will mention it. The ping is shown alongside
// only when there is a lead, so both questions are answered without conflating
// them.
function momentLine({ ev, at }, config) {
    const unix = Math.floor(at.getTime() / 1000);
    const lead = effectiveLead(ev, config);
    const ping = lead > 0 ? ` · ping ${utcTime.format(new Date(at.getTime() - lead * 60000))}` : '';
    return `${ev.emoji} **${ev.name}** — ${utcTime.format(at)} UTC (<t:${unix}:R>)${ping}`;
}

function section(content, config) {
    return [...content.windows.map(windowLine), ...content.moments.map(m => momentLine(m, config))];
}

// Officer items, for a field of their own.
//
// They used to be mixed into the day's list with a trailing "— 🎖️ officers" on
// each line, and that overflowed: a leader on a Friday with eight Sanctuary
// battles produced a 1066-character field against Discord's 1024 limit, and
// /today threw instead of rendering — the leader view of the busiest day being
// the one that failed. Splitting by audience, as the digest already does, halves
// the longest field and lets the heading carry the marker instead of every line.
function leaderLines(content, config) {
    return [
        ...content.windows.map(windowLine),
        ...content.moments.map(m => momentLine(m, config)),
        // A form belongs to its day, so it sits in the day's list: under Tomorrow
        // this is how an officer learns a question is coming.
        ...content.forms.map(ev => `📋 **${ev.name}** — ${ev.time} UTC`)
    ];
}

// `isLeader` comes from the caller: a leader running this sees their own tasks
// too, marked. Everyone else sees only what is theirs to act on.
function buildTodayList(config, now = new Date(), { isLeader = false } = {}) {
    const tomorrow = new Date(startOfUtcDay(now) + DAY_MS);

    // `from` is the current moment for today, so what has already happened is not
    // announced, but the start of the day for tomorrow, where nothing has.
    const forDay = from => {
        const day = startOfUtcDay(from);
        const own = dayContent(config.events, config, day, 'everyone', from);
        const theirs = isLeader ? dayContent(config.events, config, day, 'leaders', from) : null;
        return {
            ...own,
            leaderLines: theirs ? leaderLines(theirs, config) : [],
            awaiting: theirs?.awaiting ?? []
        };
    };

    const today = forDay(now);
    const next = forDay(tomorrow);

    const todayLines = section(today, config);
    const tomorrowLines = section(next, config);

    const embed = new EmbedBuilder()
        .setTitle('📋 Upcoming events')
        .setColor(0x5865f2)
        .addFields(
            {
                name: '📅 Today (remaining)',
                value: todayLines.length ? todayLines.join('\n') : '🎉 Nothing left today.'
            },
            {
                name: '🌅 Tomorrow',
                value: tomorrowLines.length ? tomorrowLines.join('\n') : '— Nothing scheduled.'
            }
        );

    // Officer work in its own field, both days, tomorrow's marked — the same shape
    // the digest uses when a server has no officer channel. Only for a caller who
    // holds the leaders role; everyone else never sees it.
    if (isLeader) {
        const theirs = [
            ...today.leaderLines,
            ...(next.leaderLines.length ? ['', '**Tomorrow**', ...next.leaderLines] : [])
        ];
        if (theirs.length) embed.addFields({ name: '🎖️ For officers', value: theirs.join('\n') });
    }

    // A standing list, not part of a day: an outstanding time stays open from the
    // form's arrival until the event it times, which is several days. In the day
    // sections it would print a Sunday battle under "Today" and again under
    // "Tomorrow", so it gets a field of its own.
    if (today.awaiting.length) {
        embed.addFields({
            name: '🗳️ Waiting on a time from officers',
            value: `${today.awaiting.map(ev => `${ev.emoji} **${ev.name}**`).join('\n')}\n_No reminder is sent for these until the time is set._`
        });
    }

    if (!config.channelId) {
        embed.setDescription("⚠️ No announcement channel set — reminders won't send until you set one in `/config`.");
    }

    return { embeds: [embed] };
}

module.exports = { buildTodayList };
