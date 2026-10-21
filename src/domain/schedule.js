const { TIME_REGEX, DATE_REGEX } = require('../config/constants');
const { startDateParts, utcWeekSpan } = require('../lib/time');
const { effectiveLead, isDigestOnly } = require('./events');

const DAY_MS = 86400000;
const CYCLE_WEEKS = 4;

// How far ahead to look for the next qualifying day. A cycle event can sit a
// whole rotation away, so it needs a wider window than daily/weekly.
//
// The +1 is for a lead that crosses midnight. Such an event's fire lands the day
// BEFORE its event day, so a caller standing exactly on one fire is a day behind
// where the scan starts counting — and the next qualifying event day sits one
// past the end of the window. Without it `nextFireAfter` returns null there and
// `firesInRange` stops after a single fire: 1 over three months instead of 13.
const MIDNIGHT_LEAD_DAY = 1;
const SCAN_DAYS = {
    cycle: CYCLE_WEEKS * 7 + 7 + MIDNIGHT_LEAD_DAY,
    default: 8 + MIDNIGHT_LEAD_DAY
};

// THE scheduling rules. Everything is UTC: Kingshot's server time is UTC, so an
// event's stored time is already the time it fires. The reminder scheduler and
// /today both read fire instants from here, so there is one definition only.

// Which week of the game's 4-week rotation a UTC day falls in, counted from the
// day the server declared week 1. Returns 1-4, and handles days before the
// anchor so a freshly-set anchor does not break events dated earlier.
function rotationWeek(dayMs, anchor) {
    const anchorMs = Date.UTC(anchor.year, anchor.month - 1, anchor.day);
    const weeks = Math.floor(Math.floor((dayMs - anchorMs) / DAY_MS) / 7);
    return (((weeks % CYCLE_WEEKS) + CYCLE_WEEKS) % CYCLE_WEEKS) + 1;
}

// Which rotation week the server is in right now, or null while no anchor is set.
//
// "Right now" means the week this Monday starts, not this instant — a rotation week
// is a block of seven days, and asking on the Sunday must still answer for the week
// that is ending. Shared so the panel's rotation line and the setup flow cannot
// come to different conclusions about what week it is.
function currentRotationWeek(config = {}, now = new Date()) {
    if (!config.cycleAnchorDate) return null;
    const monday = utcWeekSpan(now).start;
    return rotationWeek(
        Date.UTC(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate()),
        startDateParts(config.cycleAnchorDate)
    );
}

// The anchor an interval event counts from: its own if set, otherwise the
// guild's. Existing events have none, so they keep using the guild's.
function intervalAnchor(ev, config) {
    return ev.anchorDate || config.startDate || null;
}

// Does a reminder start on this UTC day, ignoring `repeat_days`?
function isBaseDay(ev, config, dayMs) {
    if (ev.type === 'daily') return true;

    const days = (ev.days || []).map(Number);
    if (!days.length) return false;
    if (!days.includes(new Date(dayMs).getUTCDay())) return false;

    if (ev.type === 'weekly') return true;

    // cycle: the weekday has to fall in one of the event's rotation weeks.
    const weeks = (ev.cycleWeeks || []).map(Number);
    if (!weeks.length || !config.cycleAnchorDate) return false;
    return weeks.includes(rotationWeek(dayMs, startDateParts(config.cycleAnchorDate)));
}

// `repeat_days: 3` means the same reminder on the base day and the two after it,
// which is how one row covers a multi-day phase.
function firesOnDay(ev, config, dayMs) {
    const repeat = Math.max(1, Number(ev.repeatDays) || 1);
    for (let back = 0; back < repeat; back++) {
        if (isBaseDay(ev, config, dayMs - back * DAY_MS)) return true;
    }
    return false;
}

// Next reminder instant strictly after `after`, or null if the event would not fire.
function nextFireAfter(ev, config, after) {
    if (ev.enabled === false) return null;
    // A window ("vote sometime in the next two days") has no instant to fire at.
    // It reaches people through the digest instead — see domain/digest.js.
    if (isDigestOnly(ev)) return null;
    if (!TIME_REGEX.test(ev.time)) return null;

    const [hour, minute] = ev.time.split(':').map(Number);
    const lead = effectiveLead(ev, config);

    if (ev.type === 'once') {
        if (!ev.date || !DATE_REGEX.test(ev.date)) return null;
        const [y, mo, d] = ev.date.split('-').map(Number);
        const fire = new Date(Date.UTC(y, mo - 1, d, hour, minute) - lead * 60000);
        return fire > after ? fire : null;
    }

    if (ev.type === 'interval') {
        const anchor = intervalAnchor(ev, config);
        if (!anchor) return null;
        const sp = startDateParts(anchor);
        const step = (Number(ev.intervalHours) || 48) * 60 * 60 * 1000;
        const first = Date.UTC(sp.year, sp.month - 1, sp.day, hour, minute) - lead * 60000;

        // Occurrences of the interval itself, then the repeat days hanging off
        // each one; the soonest of the two wins.
        let base = new Date(first);
        while (base <= after) base = new Date(base.getTime() + step);

        const repeat = Math.max(1, Number(ev.repeatDays) || 1);
        if (repeat > 1) {
            let occurrence = new Date(first);
            while (occurrence.getTime() + (repeat - 1) * DAY_MS <= after.getTime()) {
                occurrence = new Date(occurrence.getTime() + step);
            }
            for (let k = 1; k < repeat; k++) {
                const extra = new Date(occurrence.getTime() + k * DAY_MS);
                if (extra > after && extra < base) return extra;
            }
        }
        return base;
    }

    // daily / weekly / cycle: walk forward over EVENT days, not reminder days.
    //
    // "Every Monday" is a statement about when the event happens, so the weekday
    // (and, for cycle, the rotation week) is read from the event's day. The
    // reminder is then that instant minus the lead, which may legitimately land
    // on the day before: a 00:05 event with a 10-minute lead pings at 23:55 the
    // previous evening. Subtracting from the full instant also wraps across
    // midnight by construction, with no clock arithmetic of its own.
    const scan = SCAN_DAYS[ev.type] ?? SCAN_DAYS.default;
    for (let i = 0; i < scan; i++) {
        const eventDay = Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate() + i);
        const eventAt = eventDay + (hour * 60 + minute) * 60000;
        const fire = new Date(eventAt - lead * 60000);

        if (fire <= after) continue;
        if (!firesOnDay(ev, config, eventDay)) continue;

        return fire;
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

module.exports = { nextFireAfter, firesInRange, rotationWeek, currentRotationWeek };
