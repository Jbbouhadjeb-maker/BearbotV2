const { DAY_SHORT } = require('../config/constants');
const { inputScope, timedAfter } = require('./catalog');
const { effectiveLead } = require('./events');
const { phaseLabel } = require('./eventGroups');

// What a catalog phase is, in words, for the editor to state rather than offer.
//
// The editor was built for hand-made events and reused for catalog phases, where
// most of its controls are wrong: changing a Swordland battle's **type**, its
// **weekday** or its **rotation weeks** desyncs it from the game the catalog
// describes, and its **time** is overwritten by the next officer form.
//
// So those stop being controls and become facts. An admin can still see why the
// event fires when it does — which the picker never taught them — without being
// invited to break it.

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function whenItRuns(ev) {
    if (ev.type === 'interval') return `every ${ev.intervalHours || 48} hours`;

    const days = (ev.days || []).map(d => (ev.days.length === 1 ? WEEKDAYS[d] : DAY_SHORT[d]));
    const weekdays = days.length ? days.join(' and ') : 'no day set';

    if (ev.type === 'cycle' && ev.cycleWeeks?.length) {
        const weeks = ev.cycleWeeks.length === 4 ? 'every week' : `rotation ${plural(ev.cycleWeeks)}`;
        return `${weekdays}, ${weeks}`;
    }
    if (ev.type === 'once') return ev.date ? `once, on ${ev.date}` : 'once, no date set';
    return weekdays;
}

const plural = weeks => (weeks.length === 1 ? `week ${weeks[0]}` : `weeks ${weeks.join(' and ')}`);

// Where the time comes from, which is the part an admin most needs told: three of
// the four answers mean it is not theirs to type.
function whereTheTimeComesFrom(ev, config = {}) {
    if (ev.notify === 'digest') {
        return 'No set time — it runs all day and is named in the daily summary.';
    }
    if (ev.notify === 'prompt') {
        return 'Posts the officer form at this time. Not a reminder.';
    }

    // Timed from the last of several answers rather than from one — Sanctuary's
    // reward window follows whichever battle is last, and says how long is left on
    // each. Neither the hour nor the wording is the admin's, and neither exists
    // until leaders answer.
    const after = timedAfter(ev.presetKey, ev.phaseKey);
    if (after) {
        const offset = ev.timeOffset ? `, plus ${ev.timeOffset} minutes` : '';
        return ev.timeConfirmed
            ? `**${ev.time} UTC** — after the last battle of the day${offset}. Worked out each occurrence.`
            : `Set from the last battle of the day${offset}, once leaders have given the times.`;
    }

    const scope = inputScope(ev.presetKey, ev.timeSource);

    if (scope === 'per_occurrence') {
        const form = (config.events || []).find(e => e.groupId === ev.groupId && e.notify === 'prompt');
        const day = form?.days?.length ? ` on ${WEEKDAYS[form.days[0]]}` : '';
        const offset = ev.timeOffset ? `, plus ${ev.timeOffset} minutes` : '';

        return ev.timeConfirmed
            ? `**${ev.time} UTC** — set by the officer form${day}${offset}. It is asked again each occurrence.`
            : `Set by the officer form${day}${offset}. Nothing is sent until leaders answer it.`;
    }

    if (scope === 'setup') {
        return ev.timeConfirmed ? `**${ev.time} UTC** — a time your alliance chose.` : 'Waiting for a time from you.';
    }

    return `**${ev.time} UTC** — fixed by the game.`;
}

// The read-only block at the top of a catalog phase's editor.
function phaseFacts(ev, config = {}) {
    const lead = effectiveLead(ev, config);
    const leadLine =
        ev.notify === 'reminder'
            ? `\n⏱️ Reminder **${lead} min** before${ev.leadOverride == null ? ' _(server default)_' : ''}`
            : '';

    return (
        `📅 **${whenItRuns(ev)}** — from the catalog\n` +
        `🕒 ${whereTheTimeComesFrom(ev, config)}${leadLine}` +
        (ev.message ? `\n💬 ${ev.message}` : '')
    );
}

module.exports = { phaseFacts, whenItRuns, whereTheTimeComesFrom, phaseLabel };
