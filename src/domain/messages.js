const { DAY_SHORT } = require('../config/constants');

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

module.exports = { buildMessage, formatEventLine };
