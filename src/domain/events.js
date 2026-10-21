const { randomUUID } = require('crypto');

const { DEFAULT_LEAD } = require('../config/constants');

function newEvent(props = {}) {
    return {
        id: randomUUID(),
        name: 'New Event',
        emoji: '📌',
        type: 'daily',
        time: '12:00',
        lead: 10,
        intervalHours: 48,
        days: [],
        date: null,
        message: null, // optional custom text; falls back to the default reminder when blank
        enabled: true,
        ...props
    };
}

function findEvent(config, id) {
    return (config.events || []).find(e => e.id === id);
}

// How many minutes before an event its reminder goes out.
//
// `leadOverride` is per-event and wins; without one the event follows the
// server's default, so changing that setting moves every event that has not
// opted out rather than only the ones added afterwards.
//
// `lead` is the pre-007 column, read only for an event that predates the
// override and has not been migrated.
function effectiveLead(ev, config = {}) {
    // Only `leadOverride` is consulted. The pre-007 `lead` column is NOT NULL, so
    // a seeded row that means "no opinion" is stored as 0 — indistinguishable
    // from someone deliberately choosing "on time". Reading it here would pin
    // every seeded event to 0 and make the server default do nothing.
    //
    // Nothing is lost: the migration copied each existing lead into its override,
    // and the repository does the same for anything loaded from older data.
    if (ev.leadOverride !== null && ev.leadOverride !== undefined) return Number(ev.leadOverride) || 0;
    return Number(config.defaultLead ?? DEFAULT_LEAD) || 0;
}

// A phase people are told about in the digest rather than at an instant.
const isDigestOnly = ev => ev.notify === 'digest';

// A phase that asks a question instead of making a statement: at its time it
// posts a form to the officers, and the answer times other phases.
const isPrompt = ev => ev.notify === 'prompt';

// The phases a prompt supplies times for — same event, and named by its inputs.
function dependentsOf(prompt, events = []) {
    const wanted = new Set(prompt.collects || []);
    if (!wanted.size) return [];
    return events.filter(ev => ev.groupId && ev.groupId === prompt.groupId && wanted.has(ev.timeSource));
}

module.exports = { newEvent, findEvent, effectiveLead, isDigestOnly, isPrompt, dependentsOf };
