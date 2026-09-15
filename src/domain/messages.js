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
    let sched;
    if (ev.type === 'daily') sched = `daily ${ev.time}`;
    else if (ev.type === 'interval') sched = `every ${ev.intervalHours || 48}h @ ${ev.time}`;
    else if (ev.type === 'weekly')
        sched = `${(ev.days || []).map(d => DAY_SHORT[d]).join('/') || 'no days'} ${ev.time}`;
    else sched = `once ${ev.date || 'no date'} ${ev.time}`;
    const off = ev.enabled === false ? ' _(disabled)_' : '';
    const custom = ev.message ? ' 💬' : '';
    return `${ev.emoji} **${ev.name}** — ${sched}, ${leadStr}${off}${custom}`;
}

module.exports = { buildMessage, formatEventLine };
