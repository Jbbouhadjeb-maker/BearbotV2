const { randomUUID } = require('crypto');

const { DEFAULT_LEAD, PHASE_SEPARATOR } = require('../config/constants');
const catalog = require('../data/catalog.json');
const { dependentsOf, newEvent } = require('./events');

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// Shown while a phase is dormant. Never sent: a dormant row is disabled, and the
// panel labels it "needs a time" rather than presenting this as real.
const PLACEHOLDER_TIME = '12:00';

const dayNumber = name => WEEKDAYS.indexOf(String(name || '').toLowerCase());

// Entries every server gets without asking. `core` is the alliance's business
// rather than one player's; `confirmed` means someone who plays it said so.
function seededPresets() {
    return catalog.events.filter(ev => ev.tier === 'core' && ev.confidence === 'confirmed');
}

function findPreset(key) {
    return catalog.events.find(ev => ev.key === key) || null;
}

// Whether a missing time is one the alliance can answer now or one nobody can
// answer yet:
//
//   setup          — asked once, at setup. The two Bear Trap runs and Viking.
//   per_occurrence — decided by a vote each time round, so there is nothing to
//                    ask until the vote happens.
//
// Kept out of the events table and read back from the catalog, because it is a
// property of the event as the game runs it, not of one server's copy.
function inputScope(presetKey, inputKey) {
    if (!inputKey) return null;
    return findPreset(presetKey)?.inputs?.find(i => i.key === inputKey)?.scope ?? null;
}

// The inputs a phase is timed AFTER the last of, or null for the ordinary case.
//
// Sanctuary's reward window opens after the last battle of the day, so its hour is
// not one input's answer but a function of several. Read back from the catalog the
// way `inputScope` is, rather than earning a column: it is a property of the event
// as the game runs it, not of one server's copy.
function timedAfter(presetKey, phaseKey) {
    return findPreset(presetKey)?.phases?.find(p => p.key === phaseKey)?.time_after ?? null;
}

// Does this phase's time come from a vote, one way or another? Either it is one
// per-occurrence answer, or it follows the last of a list of them.
const votedTime = ev =>
    inputScope(ev.presetKey, ev.timeSource) === 'per_occurrence' || Boolean(timedAfter(ev.presetKey, ev.phaseKey));

// Which of a list this input is, or null when it is not one of a list.
const listIndex = (presetKey, inputKey) => findPreset(presetKey)?.inputs?.find(i => i.key === inputKey)?.index ?? null;

// The times this occurrence is still waiting for — THE definition, read by the
// officer digest, the panel and the form alike.
//
// For a fixed list — Swordland's two legions — it is simply the unconfirmed ones.
// A `time_list` needs bounding, because the rows exist for the most battles the
// game allows while a given week may use three: without the bound the officer
// digest chased five battles that were not happening, every day, AFTER a correct
// answer.
//
// `expectedCount` on the form is what the leaders committed to. Before they have
// said, the question is one question, not eight — so one row stands for it.
function outstandingTimes(prompt, events = []) {
    const deps = dependentsOf(prompt, events);
    const indexOf = dep => listIndex(prompt.presetKey, dep.timeSource);

    const listed = deps.filter(dep => indexOf(dep) !== null).sort((a, b) => indexOf(a) - indexOf(b));
    const fixed = deps.filter(dep => indexOf(dep) === null);

    const expected = Number.isInteger(prompt.expectedCount) ? prompt.expectedCount : null;
    const inPlay = listed.slice(0, expected ?? Math.min(1, listed.length));

    return [...fixed, ...inPlay].filter(dep => dep.timeConfirmed === false);
}

// The rows a form times whose hour is worked out from the others — Sanctuary's
// reward window. Not dependents: they have no `timeSource` of their own, so the
// form never asks for them, and the handler computes them from what it did ask.
function summaryRows(prompt, events = []) {
    const collects = new Set(prompt.collects || []);
    return events.filter(ev => {
        if (ev.groupId !== prompt.groupId) return false;
        const after = timedAfter(ev.presetKey, ev.phaseKey);
        return Boolean(after) && after.some(key => collects.has(key));
    });
}

// A moment whose time the alliance can supply right now.
const awaitingSetup = ev => ev.notify !== 'digest' && ev.timeConfirmed === false && !votedTime(ev);

// A moment waiting on a vote — asking about it now would be asking too early.
const awaitingVote = ev => ev.notify !== 'digest' && ev.timeConfirmed === false && votedTime(ev);

// Which weekdays a phase lands on. A phase says this one of three ways, and the
// offset form is relative to the event's own start day.
function phaseDays(preset, phase) {
    if (phase.days?.length) return phase.days.map(dayNumber).filter(d => d >= 0);
    if (phase.day) return [dayNumber(phase.day)].filter(d => d >= 0);

    if (phase.day_offset !== undefined && preset.start_day) {
        return [(dayNumber(preset.start_day) + phase.day_offset + 7) % 7];
    }
    return [];
}

// What time the phase runs, and whether anyone has actually said so.
//
// Three of the four answers leave it dormant, which is the point: the catalog
// knows the shape of an event, but only the alliance knows when it runs it.
function phaseTime(phase) {
    if (phase.time_from) {
        // Decided per occurrence by a vote or a setup answer.
        return { time: PLACEHOLDER_TIME, timeSource: phase.time_from, confirmed: false };
    }
    if (phase.time?.utc) {
        // `fixed` means the game sets it, so the bot already knows it for real.
        return { time: phase.time.utc, timeSource: null, confirmed: phase.time.fixed === true };
    }
    // No time in the catalog at all: only the alliance can say.
    return { time: PLACEHOLDER_TIME, timeSource: null, confirmed: false };
}

// One catalog entry becomes one event row per phase, tied together by a group id.
//
// Everything here is vocabulary the scheduler already speaks — `cycle`, `days`,
// `repeat_days`, `interval_hours`. Phase 4 writes rows; it teaches the scheduler
// nothing new.
function expandPreset(preset, { groupId = randomUUID(), idFor = () => randomUUID() } = {}) {
    const multiPhase = (preset.phases || []).length > 1;

    return (preset.phases || []).map(phase => {
        const { time, timeSource, confirmed } = phaseTime(phase);
        const days = phaseDays(preset, phase);
        const digest = phase.notify === 'digest';
        // A form is posted AT its hour, never before it: a lead would push a
        // midnight prompt back into the previous day, ahead of the event it asks
        // about.
        const prompt = phase.notify === 'prompt';

        return newEvent({
            id: idFor(phase),
            // A single-phase event reads better without a suffix nobody needs.
            name: multiPhase ? `${preset.name}${PHASE_SEPARATOR}${phase.label}` : preset.name,
            emoji: preset.emoji ?? '📌',
            type: preset.recurrence,
            time,
            // Explicitly nothing, so the row falls through to the server default
            // rather than picking up newEvent's built-in 10.
            lead: null,
            // Only override the server's lead where the game actually demands
            // something different — KvK wants 30 minutes because you shield up
            // before the window opens. Everything else follows the server, so
            // one setting moves it. A window has no lead at all.
            leadOverride: prompt
                ? 0
                : digest || preset.default_lead_minutes === DEFAULT_LEAD
                  ? null
                  : (preset.default_lead_minutes ?? null),
            intervalHours: preset.interval_hours ?? null,
            days: preset.recurrence === 'interval' ? [] : days,
            cycleWeeks: preset.recurrence === 'cycle' ? (preset.cycle_weeks ?? null) : null,
            repeatDays: phase.repeat_days ?? null,
            message: phase.action ?? null,

            presetKey: preset.key,
            phaseKey: phase.key,
            groupId,
            audience: phase.audience === 'leaders' ? 'leaders' : null,
            notify: phase.notify,
            collects: phase.collects?.length ? phase.collects : null,
            timeSource,
            timeOffset: phase.time_offset_minutes ?? null,
            // Neither a window nor a form is waiting on anybody: a window has no
            // hour to confirm, and a form's hour is the catalog's own.
            timeConfirmed: digest || prompt ? true : confirmed,
            // A window and a form are both on from the start — the form has to
            // fire to ask its question at all. A moment stays dormant until
            // someone says when, because seeding a server must never send
            // anything at a time nobody chose.
            enabled: digest || prompt || confirmed
        });
    });
}

// Every seeded preset, expanded. Skips anything the guild already has, so the
// "add standard events" button is safe to press twice.
function expandSeedSet(existingEvents = []) {
    const have = new Set(existingEvents.map(ev => ev.presetKey).filter(Boolean));
    return seededPresets()
        .filter(preset => !have.has(preset.key))
        .flatMap(preset => expandPreset(preset));
}

module.exports = {
    catalog,
    expandPreset,
    expandSeedSet,
    findPreset,
    seededPresets,
    inputScope,
    timedAfter,
    listIndex,
    outstandingTimes,
    summaryRows,
    awaitingSetup,
    awaitingVote,
    phaseDays,
    phaseTime,
    PLACEHOLDER_TIME
};
