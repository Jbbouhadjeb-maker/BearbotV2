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

// Builds an embed listing reminders firing today (remaining) and tomorrow (UTC).
function buildTodayList(config, now = new Date()) {
    const startOfTomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const startOfDayAfter = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 2));

    // The scheduler schedules nothing without a channel, so list nothing then either.
    const events = config.channelId ? config.events || [] : [];

    const collect = (from, to) =>
        events.flatMap(ev => firesInRange(ev, config, from, to).map(at => ({ ev, at }))).sort((a, b) => a.at - b.at);

    const fmt = list =>
        list
            .map(({ ev, at }) => {
                const unix = Math.floor(at.getTime() / 1000);
                return `${ev.emoji} **${ev.name}** — ${utcTime.format(at)} UTC (<t:${unix}:R>)`;
            })
            .join('\n');

    const today = collect(now, startOfTomorrow);
    const tomorrow = collect(startOfTomorrow, startOfDayAfter);

    const embed = new EmbedBuilder()
        .setTitle('📋 Upcoming reminders')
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
