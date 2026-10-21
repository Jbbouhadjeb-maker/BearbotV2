const { PHASE_SEPARATOR } = require('../config/constants');
const { awaitingSetup, awaitingVote, findPreset, outstandingTimes } = require('./catalog');

// A catalog event is several rows — Swordland is four — but people think of it as
// one thing, so the panel lists it once and enable/disable/delete act on all of
// it. A hand-built event has no group id and is a group of one, which is what
// keeps every existing server looking exactly as it did.

// The name to show for a group: the preset's, or the single row's own.
function groupName(rows, presetKey) {
    return findPreset(presetKey)?.name ?? rows[0].name;
}

// A phase's own label, without the event name the group header already carries.
//
// Everything after the FIRST separator, because a phase label may contain one
// itself: "Swordland Showdown — Battle — Legion 1" is the Legion 1 battle, and
// keeping only the middle segment rendered both legions as "Battle".
function phaseLabel(ev) {
    const name = String(ev.name);
    const i = name.indexOf(PHASE_SEPARATOR);
    return i < 0 ? name : name.slice(i + PHASE_SEPARATOR.length);
}

// How a phase is getting on, for one marker per button. Five states rather than
// "timed or not", because they call for different things from the reader:
// exactly one of them is a job.
function phaseState(ev) {
    if (ev.enabled === false && ev.timeConfirmed !== false) return 'off'; // switched off by hand
    if (awaitingSetup(ev)) return 'setup'; // wants a time from the admin
    if (awaitingVote(ev)) return 'vote'; // a vote will decide it
    if (ev.notify === 'digest') return 'digest'; // a window, named in the summary
    return 'ready';
}

// The server setting an event needs before it can fire at all, or null.
//
// These are the same conditions domain/schedule.js uses to return null, read off
// the same fields — because the panel claiming an event is ready when the
// scheduler will never fire it is exactly the failure this exists to prevent.
// A second opinion about whether something can fire is how that happened.
function blockedBy(ev, config) {
    if (ev.type === 'cycle' && !config.cycleAnchorDate) return 'rotation week';
    if (ev.type === 'interval' && !(ev.anchorDate || config.startDate)) return 'start date';
    return null;
}

function groupEvents(events = [], config = {}) {
    const groups = [];
    const byId = new Map();

    for (const ev of events) {
        // Ungrouped rows never merge, not even with each other: two hand-built
        // events that happen to share a name are still two events.
        if (!ev.groupId) {
            groups.push({
                groupId: null,
                presetKey: null,
                name: ev.name,
                emoji: ev.emoji,
                rows: [ev],
                preset: false
            });
            continue;
        }

        let group = byId.get(ev.groupId);
        if (!group) {
            group = {
                groupId: ev.groupId,
                presetKey: ev.presetKey ?? null,
                name: null, // resolved once the rows are in
                emoji: ev.emoji,
                rows: [],
                preset: true
            };
            byId.set(ev.groupId, group);
            groups.push(group);
        }
        group.rows.push(ev);
    }

    for (const group of groups) {
        if (group.preset) group.name = groupName(group.rows, group.presetKey);

        // Counted rather than boolean: "2 phases need a time" is the number an
        // admin acts on, and a group is only finished when it reaches zero.
        //
        // The two counts are kept apart because only one of them is anybody's
        // job right now. A legion battle time comes from a vote that has not
        // happened, and listing it as a to-do would ask for an answer nobody has.
        group.needsTime = group.rows.filter(awaitingSetup).length;
        // Counted through the form where there is one, so a variable list shows
        // what this week owes rather than every row that exists for it: Sanctuary
        // keeps eight battle rows and a three-battle week owes three.
        //
        // Still filtered by `awaitingVote`, or Viking would be counted twice — its
        // form collects times the ADMIN supplies, which `needsTime` above already
        // has, and the panel would list it under both headings.
        const form = group.rows.find(ev => ev.notify === 'prompt');
        const outstanding = form ? outstandingTimes(form, group.rows) : group.rows;
        group.awaitingVote = outstanding.filter(awaitingVote).length;
        group.digestOnly = group.rows.every(ev => ev.notify === 'digest');
        group.enabled = group.rows.some(ev => ev.enabled);

        // Reported before anything else about the group: a time nobody has set is
        // work outstanding, but a missing rotation week means the event cannot
        // fire however complete it otherwise looks.
        group.blockedBy = group.rows.map(ev => blockedBy(ev, config)).find(Boolean) ?? null;
    }

    return groups;
}

// What the panel's event cap counts. A preset costs one slot however many phases
// it expands to, because Discord's 25-option limit applies to the chooser, which
// lists groups.
function countGroups(events = [], config = {}) {
    return groupEvents(events, config).length;
}

function rowsInGroup(events = [], groupId) {
    return groupId ? events.filter(ev => ev.groupId === groupId) : [];
}

// A group that will actually fire: nothing blocking it, and no time outstanding.
//
// One definition, because two screens agreeing that an event is "ready" only
// means anything if they are asking the same question.
const isReady = group => !group.blockedBy && !group.needsTime && !group.awaitingVote;

module.exports = { groupEvents, countGroups, rowsInGroup, phaseLabel, phaseState, blockedBy, isReady };
