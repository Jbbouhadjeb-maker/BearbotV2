const { DAY_SHORT } = require('../config/constants');

// How long is left on each reward window, when the reminder goes out.
//
// One message after the LAST battle of the day rather than one per battle: at eight
// battles that would be eight officer pings, and only a summary can state every
// window at once anyway.
//
// Each window runs `hours` from its own battle, and the message is sent at the last
// battle plus `offset` — so every figure is known the moment leaders answer the
// form, which is where this is called. Nothing is computed at send time, the same
// rule the battle times themselves follow.
//
// Battles at 13:00, 14:00 and 17:00 with a 24-hour window give, at 17:30:
//   13:00 — 19½h left · 14:00 — 20½h left · 17:00 — 23½h left
function rewardWindows(times, { hours = 24, offset = 30 } = {}) {
    const minutes = t => {
        const [h, m] = String(t).split(':').map(Number);
        return h * 60 + m;
    };
    const sortedTimes = [...times].sort((a, b) => minutes(a) - minutes(b));
    const sentAt = Math.max(...sortedTimes.map(minutes)) + offset;

    return sortedTimes.map(time => {
        const left = (minutes(time) + hours * 60 - sentAt) / 60;
        return `${time} — ${halves(left)} left`;
    });
}

// "19½h", "20h" — halves because a window offset by 30 minutes lands on them, and
// "19.5 hours" reads like a measurement rather than a deadline.
function halves(hours) {
    const whole = Math.floor(hours);
    const half = hours - whole >= 0.5;
    return `${whole === 0 && half ? '' : whole}${half ? '½' : ''}h`;
}

function buildMessage(ev) {
    // Custom messages get the event title above the text, but no countdown — a
    // custom message may just be a general reminder, not an event timing notice.
    if (ev.message && ev.message.trim()) return `${ev.emoji} **${ev.name}**\n${ev.message.trim()}`;
    const lead = Number(ev.lead) || 0;
    const when = lead > 0 ? `in ${lead} minutes` : 'NOW';
    return `${ev.emoji} **${ev.name} ${when}** ⏰`;
}

function formatEventLine(ev) {
    const lead = Number(ev.lead) || 0;
    const leadStr = lead > 0 ? `${lead}m before` : 'on time';
    // Times are UTC everywhere (Kingshot's server time), and this list is where
    // an admin checks their work — so it says so rather than leaving them to guess.
    const weekdays = (ev.days || []).map(d => DAY_SHORT[d]).join('/') || 'no days';

    let sched;
    if (ev.type === 'daily') sched = `daily ${ev.time} UTC`;
    else if (ev.type === 'interval') sched = `every ${ev.intervalHours || 48}h @ ${ev.time} UTC`;
    else if (ev.type === 'weekly') sched = `${weekdays} ${ev.time} UTC`;
    else if (ev.type === 'cycle') {
        const weeks = (ev.cycleWeeks || []).length ? `wk ${ev.cycleWeeks.join('/')}` : 'no weeks';
        sched = `${weekdays} ${ev.time} UTC (${weeks})`;
    } else sched = `once ${ev.date || 'no date'} ${ev.time} UTC`;

    const repeat = Number(ev.repeatDays) > 1 ? ` ×${ev.repeatDays}d` : '';
    sched += repeat;
    const off = ev.enabled === false ? ' _(disabled)_' : '';
    const custom = ev.message ? ' 💬' : '';
    return `${ev.emoji} **${ev.name}** — ${sched}, ${leadStr}${off}${custom}`;
}

// One line per group in the panel. A seeded group waiting on times says so
// instead of showing the placeholder, which would read as a real schedule.
function formatGroupLine(group) {
    if (group.rows.length === 1 && !group.preset) return formatEventLine(group.rows[0]);

    const phases = `${group.rows.length} phase${group.rows.length === 1 ? '' : 's'}`;
    const leaders = group.rows.some(ev => ev.audience === 'leaders') ? ' 🎖️' : '';

    // What the admin has to do comes first, because it is the only part of the
    // line they can act on.
    if (group.needsTime) {
        return `${group.emoji} **${group.name}** — ${phases}, ⏰ **${group.needsTime} need a time**`;
    }
    if (group.awaitingVote) {
        return `${group.emoji} **${group.name}** — ${phases}, 🗳️ ${group.awaitingVote} set by the vote${leaders}`;
    }

    const digest = group.digestOnly ? ' 📅 in the digest' : '';
    const off = group.enabled ? '' : ' _(disabled)_';
    return `${group.emoji} **${group.name}** — ${phases}${digest}${leaders}${off}`;
}

module.exports = {
    rewardWindows,
    buildMessage,
    formatEventLine,
    formatGroupLine
};
