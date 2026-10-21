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

// ===== ROTATION WEEKS =====
// The game's four-week rotation is counted in whole weeks from a Monday, so
// "which week is this" is asked in several places — the picker, its confirmation
// and the panel. Kept here so they cannot disagree about it, which is how setting
// the rotation on a Sunday came to be a week out.

const DAY_MS = 86400000;

// The Monday starting the UTC week an instant falls in.
function mondayOf(now) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)));
}

// The Monday-to-Sunday week containing an instant, and the Monday after it.
function utcWeekSpan(now) {
    const start = mondayOf(now);
    return {
        start,
        end: new Date(start.getTime() + 6 * DAY_MS),
        nextStart: new Date(start.getTime() + 7 * DAY_MS)
    };
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Mon 21 – Sun 27 Sep", or with both months when the week straddles one.
// Naming the days is the whole point: "this week" alone is what people misread.
function formatWeekSpan({ start, end }) {
    const head = `Mon ${start.getUTCDate()}`;
    const sameMonth = start.getUTCMonth() === end.getUTCMonth();
    return sameMonth
        ? `${head} – Sun ${end.getUTCDate()} ${MONTHS[end.getUTCMonth()]}`
        : `${head} ${MONTHS[start.getUTCMonth()]} – Sun ${end.getUTCDate()} ${MONTHS[end.getUTCMonth()]}`;
}

// "Monday 28 September" — for naming a boundary the reader can check against
// their own calendar.
function formatLongDay(date) {
    const MONTHS_LONG = [
        'January',
        'February',
        'March',
        'April',
        'May',
        'June',
        'July',
        'August',
        'September',
        'October',
        'November',
        'December'
    ];
    return `${DAY_NAMES[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS_LONG[date.getUTCMonth()]}`;
}

// The anchor to store so that THIS week is rotation week `week`.
//
// "This is week N" means week 1 began N-1 weeks before this Monday. Storing the
// anchor rather than the current week is what keeps the rotation advancing on its
// own afterwards.
function anchorForWeek(now, week) {
    const anchor = new Date(mondayOf(now).getTime() - (week - 1) * 7 * DAY_MS);
    return anchor.toISOString().slice(0, 10);
}

// Plain UTC calendar date ("YYYY-MM-DD") `offsetDays` after `now`.
//
// A date, not an instant: storing a timestamp made the panel render the day in the
// viewer's local zone, so a UTC+offset user saw "today" while the stored UTC day
// was the day before — pushing interval events off their cycle.
function utcDateAfter(now, offsetDays) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays))
        .toISOString()
        .slice(0, 10);
}

module.exports = {
    tzOffsetMs,
    zonedTimeToUtc,
    dateParts,
    startDateParts,
    mondayOf,
    utcWeekSpan,
    formatWeekSpan,
    formatLongDay,
    anchorForWeek,
    utcDateAfter
};
