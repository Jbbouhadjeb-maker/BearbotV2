const { awaitingSetup, expandSeedSet, inputScope } = require('./catalog');
const { groupEvents } = require('./eventGroups');
const { phaseLabel } = require('./eventGroups');
const { formsDue, openQuestions } = require('./digest');
const { currentRotationWeek, nextFireAfter } = require('./schedule');
const { formatLongDay } = require('../lib/time');

// What a server still has to answer, in the order things break without it.
//
// Derived rather than scripted, for two reasons. It reads the same conditions the
// /config panel uses — `blockedBy` and `awaitingSetup` — so the flow and the panel
// cannot disagree about what is outstanding. And because it is derived, the list
// shrinks as things are answered: a half-configured server resumes at the first
// thing still missing, and a finished one is told there is nothing left rather
// than being walked through anyway.
//
// A new admin is otherwise handed twelve buttons in no order, with nothing saying
// which of them matter.

// How many groups a given server setting is holding up. Said out loud on each
// step, because "6 events cannot fire until this is set" is the reason to answer
// it, and nothing else on screen says so.
function blockedCount(groups, reason) {
    return groups.filter(g => g.blockedBy === reason).length;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Is this time needed for the week the server is actually in?
//
// A time for an event restricted to other rotation weeks is not setup's business.
// Asking a server that joined in week 3 for its Viking hour — a fortnight away,
// with nothing on screen saying so — is the question that prompted this: it read as
// arbitrary beside the two Bear Trap times that were needed in two days.
//
// Deferred, not dropped. The event's own form asks on its own week, as every other
// week-restricted event already does, and `/config` keeps listing it under
// "⏰ Needs a time" throughout.
//
// Unknown week — the rotation has not been answered yet — counts as needed, so
// nothing is hidden on the strength of a guess.
function neededThisWeek(ev, config, now) {
    const weeks = (ev.cycleWeeks || []).map(Number);
    if (!weeks.length) return true; // not tied to the rotation at all: Bear Trap

    const week = currentRotationWeek(config, now);
    return week === null || weeks.includes(week);
}

// When this phase first runs, for the step to say so. Three questions in a row with
// no sense of which is imminent is what made the order feel arbitrary.
function firstRun(ev, config, now) {
    const at = nextFireAfter({ ...ev, lead: 0, leadOverride: 0, enabled: true }, config, now);
    return at ? ` · first runs ${formatLongDay(at)}` : '';
}

function setupSteps(config = {}, now = new Date()) {
    const events = config.events || [];
    const groups = groupEvents(events, config);
    const steps = [];

    if (!config.channelId) {
        steps.push({
            key: 'channel',
            kind: 'channel',
            title: '📢 Where should reminders go?',
            why: 'Nothing is sent anywhere until this is set.'
        });
    }

    const byRotation = blockedCount(groups, 'rotation week');
    if (byRotation) {
        steps.push({
            key: 'rotation',
            kind: 'rotation',
            title: '🔄 Which week of the rotation is this?',
            why: `${plural(byRotation, 'event')} cannot fire until this is set.`
        });
    }

    const byStartDate = blockedCount(groups, 'start date');
    if (byStartDate) {
        steps.push({
            key: 'startDate',
            kind: 'startDate',
            title: '📅 Which day does Bear Trap count from?',
            // "cannot fire" rather than "runs", so one event and several read the
            // same way — no "1 event run every 48 hours".
            why: `${plural(byStartDate, 'event')} cannot fire until this is set — Bear Trap repeats every 48 hours from that day.`
        });
    }

    // One step per time, rather than one step listing them all: the request was
    // to be asked one thing at a time, and these are genuinely separate answers —
    // an alliance runs its two Bear Traps at different hours.
    //
    // Soonest first, so the order matches what is most urgent rather than the order
    // the catalog happens to list them in.
    const times = events
        .filter(ev => awaitingSetup(ev) && neededThisWeek(ev, config, now))
        .map(ev => ({ ev, at: nextFireAfter({ ...ev, lead: 0, leadOverride: 0, enabled: true }, config, now) }))
        .sort((a, b) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity));

    for (const { ev } of times) {
        steps.push({
            key: `time:${ev.id}`,
            kind: 'time',
            eventId: ev.id,
            title: `⏰ What time is ${phaseLabel(ev)}?`,
            why:
                `Part of ${groups.find(g => g.groupId === ev.groupId)?.name ?? ev.name}. ` +
                `Only your alliance knows this${firstRun(ev, config, now)}.`
        });
    }

    // Times a FORM would normally ask for, where its day has already gone.
    //
    // A per-occurrence time is not setup's business as a rule: it changes every
    // round and the officer form asks on the day. But a server starting mid-week has
    // missed that day — the vote has happened, the answer exists, and it is simply
    // late. Leaving it out meant setup said "complete" while five battles that week
    // stayed silent, which is what was reported.
    //
    // One step per FORM rather than per time: one modal collects all of a form's
    // times, and a variable one needs its count asked first.
    for (const { form, dueAt, waiting } of openQuestions(events, config, now)) {
        if (dueAt >= now) continue; // not due yet — the form itself will ask, on the day

        steps.push({
            key: `form:${form.id}`,
            kind: 'form',
            eventId: form.id,
            title: `${form.emoji} ${phaseLabel(form)}`,
            // Names the day it was due, so being asked for something that sounds
            // like a past event makes sense rather than looking like a bug.
            why:
                `${groups.find(g => g.groupId === form.groupId)?.name ?? form.name} — ` +
                `due ${formatLongDay(dueAt)}, and ${plural(waiting.length, 'reminder')} ` +
                'cannot be sent until it is answered.'
        });
    }

    return steps;
}

// The two settings worth asking about in the flow but never worth blocking on.
//
// Kept OUT of `setupSteps` on purpose: a server with neither still works — leader
// items ride along in the member channel, marked — so counting them as outstanding
// would have the panel nag for ever about something nobody has to do.
function optionalSteps(config = {}) {
    const steps = [];

    if (!config.leaderChannelId) {
        steps.push({
            key: 'officerChannel',
            kind: 'officerChannel',
            optional: true,
            title: '🎖️ Do your officers have their own channel?',
            why: 'Officer forms and leader-only reminders go there. Without one they ride along in the reminder channel, marked 🎖️.'
        });
    }

    if (!config.leaderRole) {
        steps.push({
            key: 'leaderRole',
            kind: 'leaderRole',
            optional: true,
            title: '🎖️ Is there a leaders role to ping?',
            why: 'Pinged for officer-only reminders. Without one they ping whoever members are pinged by.'
        });
    }

    return steps;
}

// The order the guided flow walks, with the optional block spliced in.
//
// Right after the reminder channel, which is the point: by the time any form is
// posted or any battle time is announced to members, the bot already knows where
// officer messages belong. Asked at the end, those answers would arrive after the
// messages they govern.
function flowSteps(config = {}, now = new Date()) {
    const required = setupSteps(config, now);
    const optional = optionalSteps(config);
    const afterChannel = required.findIndex(s => s.kind === 'channel') + 1;

    return [...required.slice(0, afterChannel), ...optional, ...required.slice(afterChannel)];
}

// Settings worth offering once the required ones are done, presented as clearly
// optional. The failure of the current panel is that required and optional sit
// side by side looking identical.
function optionalSettings(config = {}) {
    return [
        { key: 'set_role', label: 'Who to ping', set: Boolean(config.mentionRole), hint: 'defaults to @everyone' },
        {
            key: 'set_leader_channel',
            label: 'Officer channel',
            set: Boolean(config.leaderChannelId),
            hint: 'leader-only phases go there'
        },
        {
            key: 'set_leader_role',
            label: 'Leaders role',
            set: Boolean(config.leaderRole),
            hint: 'who to ping for those'
        },
        { key: 'set_digest', label: 'Daily summary', set: true, hint: 'on, three times a day' }
    ];
}

// How many questions this server will ever be asked, answered or not.
//
// Derived rather than remembered, so "Step 2 of 6" survives between interactions
// without keeping flow state anywhere. Counting only what is outstanding would
// give a shrinking denominator — "step 1 of 5" after answering the first of six —
// and storing the original total would mean putting UI bookkeeping in the schema.
function setupProgress(config = {}, now = new Date()) {
    const events = config.events || [];

    let total = 1; // every server needs a channel
    if (events.some(ev => ev.type === 'cycle')) total += 1; // a rotation week
    if (events.some(ev => ev.type === 'interval')) total += 1; // a start date

    // Times the alliance supplies once, whether or not they have yet — but only
    // the ones this week actually needs, matching what `setupSteps` will ask for.
    //
    // Answering the ROTATION WEEK can therefore reduce the total, because until
    // then there is no way to know which weeks are in play. That is new
    // information rather than a shrinking denominator: answering a *time* still
    // never changes it, which is the property this exists to protect.
    total += events.filter(
        ev => ev.timeSource && inputScope(ev.presetKey, ev.timeSource) === 'setup' && neededThisWeek(ev, config, now)
    ).length;

    // Overdue forms, counted whether or not they have been answered — which is why
    // `formsDue` exists rather than reusing `openQuestions`. Counting only the open
    // ones would make the denominator fall by one every time somebody answered,
    // exactly the shrinking total the comment above refuses.
    total += formsDue(events, config, now).length;

    const outstanding = setupSteps(config, now).length;
    return { outstanding, total, done: Math.max(0, total - outstanding) };
}

// A server back to the state a fresh join leaves it in.
//
// Lives here because a reset IS "make setup ask everything again", and `setupSteps`
// above is what decides what that means — so the two cannot come apart.
//
// Everything but the name is left off the object rather than nulled: `saveAll`
// coalesces each field with `??` to its default, so an absent key writes the
// default. That is why this needs no migration and no delete statement.
//
// The Discord server name is kept because it is not setup — it is what the server
// is called, refreshed whenever the bot sees it.
//
// Player accounts and gift codes live in their own tables and are untouched. This
// resets reminders, not the alliance's records.
function resetConfig(config = {}) {
    return { name: config.name ?? null, events: expandSeedSet() };
}

module.exports = { setupSteps, optionalSteps, flowSteps, setupProgress, optionalSettings, resetConfig };
