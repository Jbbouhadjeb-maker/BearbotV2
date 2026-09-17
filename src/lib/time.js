const { DATE_REGEX } = require('../config/constants');

// ===== TIMEZONE HELPERS =====
// Offset (ms) between the given IANA timezone and UTC at a specific instant.
function tzOffsetMs(date, tz) {
    const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
    const p = dtf.formatToParts(date).reduce((a, x) => ((a[x.type] = x.value), a), {});
    const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour === '24' ? 0 : p.hour, p.minute, p.second);
    return asUTC - date.getTime();
}

// Build the UTC instant for a wall-clock time (y,mo,d,h,mi) in the given timezone.
function zonedTimeToUtc(y, mo, d, h, mi, tz) {
    const utcGuess = Date.UTC(y, mo, d, h, mi, 0);
    const offset = tzOffsetMs(new Date(utcGuess), tz);
    return new Date(utcGuess - offset);
}

// Calendar (y/mo/d) of an instant as seen in the given timezone.
function dateParts(dateLike, tz) {
    return new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    })
        .formatToParts(new Date(dateLike))
        .reduce((a, x) => ((a[x.type] = Number(x.value)), a), {});
}

// Resolve the interval anchor day (UTC y/mo/d) from config.startDate.
// New format is a plain "YYYY-MM-DD" date; legacy ISO instants fall back to their UTC day.
function startDateParts(startDate) {
    if (!startDate) return null;
    if (DATE_REGEX.test(startDate)) {
        const [year, month, day] = startDate.split('-').map(Number);
        return { year, month, day };
    }
    return dateParts(startDate, 'UTC');
}

// Wall-clock (hour,minute) shifted back by `lead` minutes, wrapped into a single day.
function subtractLead(hour, minute, lead) {
    let total = (((hour * 60 + minute - lead) % 1440) + 1440) % 1440;
    return { hour: Math.floor(total / 60), minute: total % 60 };
}

module.exports = {
    tzOffsetMs,
    zonedTimeToUtc,
    dateParts,
    startDateParts,
    subtractLead
};
