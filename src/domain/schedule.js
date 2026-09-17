const { DEFAULT_TZ, TIME_REGEX, DATE_REGEX } = require('../config/constants');
const { zonedTimeToUtc, dateParts, startDateParts, subtractLead } = require('../lib/time');

// Next reminder instant strictly after `after`, or null if the event would not fire.
// IMPORTANT: keep these rules in sync with scheduleJobs() — this expresses the same
// schedule as explicit instants (instead of node-schedule rules) so /today can list fires.
function nextFireAfter(ev, config, after) {
    if (ev.enabled === false) return null;
    if (!TIME_REGEX.test(ev.time)) return null;

    const tz = config.timezone || DEFAULT_TZ;
    const [hour, minute] = ev.time.split(':').map(Number);
    const lead = Number(ev.lead) || 0;

    if (ev.type === 'once') {
        if (!ev.date || !DATE_REGEX.test(ev.date)) return null;
        const [y, mo, d] = ev.date.split('-').map(Number);
        const fire = new Date(zonedTimeToUtc(y, mo - 1, d, hour, minute, tz).getTime() - lead * 60000);
        return fire > after ? fire : null;
    }

    if (ev.type === 'interval') {
        if (!config.startDate) return null;
        const sp = startDateParts(config.startDate);
        const step = (Number(ev.intervalHours) || 48) * 60 * 60 * 1000;
        let next = new Date(zonedTimeToUtc(sp.year, sp.month - 1, sp.day, hour, minute, tz).getTime() - lead * 60000);
        while (next <= after) next = new Date(next.getTime() + step);
        return next;
    }

    // daily / weekly: fire at the reminder time-of-day on qualifying UTC days.
    const rm = subtractLead(hour, minute, lead);
    const sp = dateParts(after, tz);
    for (let i = 0; i < 8; i++) {
        const instant = zonedTimeToUtc(sp.year, sp.month - 1, sp.day + i, rm.hour, rm.minute, tz);
        if (instant <= after) continue;
        if (ev.type === 'weekly') {
            if (!ev.days || !ev.days.length) return null;
            if (!ev.days.map(Number).includes(instant.getUTCDay())) continue;
        }
        return instant;
    }
    return null;
}

// All reminder instants for an event within [from, to).
function firesInRange(ev, config, from, to) {
    const res = [];
    let cursor = new Date(from.getTime() - 1); // include a fire landing exactly at `from`
    for (let i = 0; i < 60; i++) {
        const next = nextFireAfter(ev, config, cursor);
        if (!next || next >= to) break;
        res.push(next);
        cursor = next;
    }
    return res;
}

module.exports = { nextFireAfter, firesInRange };
