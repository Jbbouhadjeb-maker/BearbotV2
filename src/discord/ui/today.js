const { EmbedBuilder } = require('discord.js');

const { firesInRange } = require('../../domain/schedule');

// Render the clock time explicitly in UTC. Discord's <t:...:t> token would
// localize to each viewer's timezone, contradicting the "(UTC)" labelling;
// the relative (<t:...:R>) token stays since it is timezone-independent.
const utcTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
});

// Builds an embed listing EVENTS happening today (remaining) and tomorrow (UTC).
//
// Listing ping times here would answer the wrong question: someone running
// /today wants to know when the Bear Trap is, not when the bot will mention it.
// Event instants come from the same rules module with the lead set aside, and
// the ping is shown alongside only when there is one.
function buildTodayList(config, now = new Date()) {
    const startOfTomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const startOfDayAfter = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 2));

    // The scheduler schedules nothing without a channel, so list nothing then either.
    const events = config.channelId ? config.events || [] : [];

    // `lead: 0` asks the rules for the event instants themselves. Grouping by
    // those is also what puts a 00:05 event under the right day, rather than
    // under the previous one because its ping happens at 23:55.
    const collect = (from, to) =>
        events
            .flatMap(ev => firesInRange({ ...ev, lead: 0 }, config, from, to).map(at => ({ ev, at })))
            .sort((a, b) => a.at - b.at);

    const fmt = list =>
        list
            .map(({ ev, at }) => {
                const unix = Math.floor(at.getTime() / 1000);
                const lead = Number(ev.lead) || 0;
                const ping = lead > 0 ? ` · ping ${utcTime.format(new Date(at.getTime() - lead * 60000))}` : '';
                return `${ev.emoji} **${ev.name}** — ${utcTime.format(at)} UTC (<t:${unix}:R>)${ping}`;
            })
            .join('\n');

    const today = collect(now, startOfTomorrow);
    const tomorrow = collect(startOfTomorrow, startOfDayAfter);

    const embed = new EmbedBuilder()
        .setTitle('📋 Upcoming events')
        .setColor(0x5865f2)
        .addFields(
            { name: '📅 Today (remaining)', value: today.length ? fmt(today) : '🎉 Nothing left today.' },
            { name: '🌅 Tomorrow', value: tomorrow.length ? fmt(tomorrow) : '— Nothing scheduled.' }
        );

    if (!config.channelId) {
        embed.setDescription("⚠️ No announcement channel set — reminders won't send until you set one in `/config`.");
    }

    return { embeds: [embed] };
}

module.exports = { buildTodayList };
