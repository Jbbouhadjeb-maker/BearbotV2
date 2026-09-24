// Everything becomes UTC.
//
// Kingshot's server time is UTC, so a per-guild timezone only ever added a
// conversion step and a way to get reminders wrong. This migration rewrites the
// stored times of any guild that wasn't already on UTC so its reminders keep
// landing at the same real-world moment, then removes the column.
//
// A guild on UTC — which is every guild in practice — is left untouched.
//
// NOTE: a recurring local time maps to one fixed UTC time, so for a zone that
// observes DST the converted reminder follows the offset in force at conversion
// time and no longer shifts with the clocks. That is inherent in going UTC-only,
// and is why the conversion is recorded here rather than done silently.

const { tzOffsetMs } = require('../../lib/time');

const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;

// Local wall-clock (date + time) in `tz`, expressed as UTC parts.
function toUtcParts(dateStr, time, tz) {
    const [y, mo, d] = dateStr.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);

    const guess = Date.UTC(y, mo - 1, d, hh, mm, 0);
    const instant = new Date(guess - tzOffsetMs(new Date(guess), tz));

    const localDay = Date.UTC(y, mo - 1, d);
    const utcDay = Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate());

    return {
        date: instant.toISOString().slice(0, 10),
        time: instant.toISOString().slice(11, 16),
        // -1, 0 or +1. Converting can push a reminder onto the neighbouring day
        // (01:00 in Jakarta is 18:00 the day before in UTC), which matters for
        // weekly weekdays and for the interval anchor.
        dayShift: Math.round((utcDay - localDay) / 86400000)
    };
}

function up(db) {
    const guilds = db
        .prepare("SELECT guild_id, timezone, start_date FROM guilds WHERE timezone IS NOT NULL AND timezone <> 'UTC'")
        .all();

    const events = db.prepare('SELECT id, type, time, days, date FROM events WHERE guild_id = ?');
    const updateEvent = db.prepare('UPDATE events SET time = @time, days = @days, date = @date WHERE id = @id');
    const updateGuild = db.prepare('UPDATE guilds SET start_date = ? WHERE guild_id = ?');

    for (const guild of guilds) {
        const tz = guild.timezone;
        // Any concrete day works for reading the offset; the anchor is the most
        // meaningful one, so interval grids line up with what players expect.
        const reference = guild.start_date || new Date().toISOString().slice(0, 10);
        let guildDayShift = 0;

        for (const ev of events.all(guild.guild_id)) {
            if (!TIME_RE.test(ev.time || '')) continue;

            const basis = ev.type === 'once' && ev.date ? ev.date : reference;
            const { date, time, dayShift } = toUtcParts(basis, ev.time, tz);
            guildDayShift = dayShift;

            const days =
                ev.type === 'weekly' && dayShift !== 0
                    ? JSON.stringify(JSON.parse(ev.days || '[]').map(d => (((Number(d) + dayShift) % 7) + 7) % 7))
                    : ev.days;

            updateEvent.run({
                id: ev.id,
                time,
                days,
                date: ev.type === 'once' && ev.date ? date : ev.date
            });
        }

        // The interval anchor is a date, so it moves with the same shift.
        if (guild.start_date && guildDayShift !== 0) {
            const shifted = new Date(Date.parse(`${guild.start_date}T00:00:00Z`) + guildDayShift * 86400000);
            updateGuild.run(shifted.toISOString().slice(0, 10), guild.guild_id);
        }
    }

    db.exec('ALTER TABLE guilds DROP COLUMN timezone');
}

module.exports = { up };
