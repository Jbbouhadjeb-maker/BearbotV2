const { DEFAULT_DIGEST_TIMES, TIME_REGEX } = require('../config/constants');
const { awaitingVote, outstandingTimes } = require('./catalog');
const { dependentsOf } = require('./events');
const { firesInRange } = require('./schedule');

const DAY_MS = 86400000;

// What is going on today, for the phases that have no instant of their own.
//
// A window ("vote sometime in the next two days") cannot be sent at a time,
// because there isn't one. So it is named in a digest a few times a day instead,
// alongside the moments still to come — which together read as the day's agenda
// rather than as an alarm.

const startOfUtcDay = d => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

// Does this event run on this UTC day?
//
// Asked by running the event through the real scheduling rules rather than
// re-deriving them: a probe copy with no lead and a fixed midday time, over the
// one day. That way rotation weeks, repeat_days and interval spacing are all
// handled by the code that is already tested, and the digest cannot drift from
// the scheduler's idea of when something happens.
function runsOn(ev, config, dayMs) {
    const probe = { ...ev, notify: 'reminder', time: '12:00', lead: 0, leadOverride: 0, enabled: true };
    return firesInRange(probe, config, new Date(dayMs), new Date(dayMs + DAY_MS)).length > 0;
}

// The window phases active on a given day.
function windowsOn(events = [], config = {}, now = new Date()) {
    const day = startOfUtcDay(now);
    return events.filter(ev => ev.enabled !== false && ev.notify === 'digest' && runsOn(ev, config, day));
}

// The timed reminders still to come in a span, as event instants — not ping
// instants. Someone reading a digest wants to know when the battle is.
function momentsIn(events = [], config = {}, from, to) {
    return (
        events
            // Forms are officer machinery, not something to be at your screen for.
            .filter(ev => ev.notify !== 'digest' && ev.notify !== 'prompt')
            .flatMap(ev => firesInRange({ ...ev, lead: 0, leadOverride: 0 }, config, from, to).map(at => ({ ev, at })))
            .sort((a, b) => a.at - b.at)
    );
}

// Leader work is separated rather than filtered away: on a server with no
// officer channel the two lists are shown together, so a task nobody is being
// told about does not simply vanish.
const isLeader = ev => ev.audience === 'leaders';

function splitByAudience(rows) {
    return {
        everyone: rows.filter(ev => !isLeader(ev)),
        leaders: rows.filter(isLeader)
    };
}

// Every question this server currently owes an answer to.
//
// ONE definition, read by the digest — which says "waiting on a time from you" —
// and by the scheduler, which posts the form. They used to disagree, and that was
// the bug: a server set up after a form's day was told every morning that it was
// waiting on a time, with nothing on screen to answer and nothing due to post one
// for up to four weeks.
//
// A question is open from the instant its form was due until the day the phases it
// times run. Bounding it at the phase's day stops a Friday battle being chased all
// weekend; bounding it at the form's day stops the next occurrence being chased
// before anyone has been asked.
//
// `dueAt` is the real instant the form was due, not the day — the scheduler claims
// that instant in `reminder_fires`, which is what makes posting a late form safe to
// attempt as often as you like.
function openQuestions(events = [], config = {}, now = new Date()) {
    const day = startOfUtcDay(now);
    const open = [];

    for (const form of events) {
        if (form.notify !== 'prompt' || form.enabled === false) continue;

        const asked = lastRunOnOrBefore(form, config, day);
        if (asked === null) continue;

        // Only the times still missing, and only while what they time is still to
        // come: once the battle has happened the question is moot.
        //
        // `outstandingTimes` is what bounds a variable list to the number this week
        // committed to — eight Sanctuary battle rows exist, a three-battle week owes
        // three answers, and the other five are not this week's business.
        const waiting = outstandingTimes(form, events).filter(dep => stillToCome(dep, config, asked, day));
        if (waiting.length) open.push({ form, dueAt: instantOn(form, config, asked), waiting });
    }

    return open;
}

// Every form this occurrence has already asked and could still be answered for,
// WHETHER OR NOT it has been.
//
// `openQuestions` narrows to the ones still owing an answer, which shrinks as they
// are answered — so it cannot be counted against. This is the stable denominator:
// how many a server was ever going to be asked this round.
//
// Bounded the same way, though: a form whose battles have all happened is not a
// question any more, and counting it would claim one that is never asked.
function formsDue(events = [], config = {}, now = new Date()) {
    const day = startOfUtcDay(now);

    return events
        .filter(ev => ev.notify === 'prompt' && ev.enabled !== false)
        .map(form => {
            const asked = lastRunOnOrBefore(form, config, day);
            if (asked === null) return null;

            const relevant = dependentsOf(form, events).some(dep => stillToCome(dep, config, asked, day));
            return relevant ? { form, dueAt: instantOn(form, config, asked) } : null;
        })
        .filter(due => due?.dueAt && due.dueAt < now);
}

// Open until the LAST day this phase runs in the occurrence, not the first.
//
// Viking hunts on Tuesday AND Thursday from one Monday form. Closing at the first
// run left Wednesday and Thursday with nobody told that Thursday's hunt had no
// time — the same silence this whole mechanism exists to prevent.
const stillToCome = (dep, config, asked, day) => {
    const last = lastRunWithin(dep, config, asked);
    return last !== null && day <= last;
};

// The instant a phase was due on a given day, as opposed to the day itself.
function instantOn(ev, config, dayMs) {
    const [at] = firesInRange(
        { ...ev, lead: 0, leadOverride: 0, enabled: true },
        config,
        new Date(dayMs),
        new Date(dayMs + DAY_MS)
    );
    return at ?? null;
}

// Phases running on a day whose form nobody has filled in yet.
//
// A dormant phase has a placeholder time, so "when it would have fired" does not
// exist — which is why this is reported by DAY rather than by instant. Without
// it, an unanswered form means silence with nothing to explain it.
function awaitingOn(events = [], config = {}, now = new Date()) {
    const day = startOfUtcDay(now);
    const asked = openQuestions(events, config, now).flatMap(q => q.waiting);

    // A phase whose form is missing or switched off has no open question, but its
    // silence still needs explaining — so it falls back to its own day.
    //
    // Restricted to per-occurrence times, which is what keeps Bear Trap out: its
    // time is asked for once, in the panel, and repeating it here every other day
    // would be nagging about something already on screen. A setup time that DOES
    // have a form — Viking's — is chased through `asked` above, because there is
    // something to press.
    const orphaned = events.filter(ev => awaitingVote(ev) && !formFor(ev, events) && runsOn(ev, config, day));

    return [...asked, ...orphaned];
}

// The form that supplies this phase's time. `dependentsOf` already knows the
// pairing — group and collected key — so this asks it the other way round rather
// than restating the rule.
function formFor(ev, events) {
    return events.find(f => f.notify === 'prompt' && f.enabled !== false && dependentsOf(f, [ev]).length > 0) ?? null;
}

// One occurrence of a catalog event spans at most a week — Swordland runs Monday
// to Sunday — so a week either side ties a form to what it times without reaching
// into the occurrence next door.
const OCCURRENCE_DAYS = 7;

function lastRunOnOrBefore(ev, config, day) {
    for (let back = 0; back <= OCCURRENCE_DAYS; back++) {
        const candidate = day - back * DAY_MS;
        if (runsOn(ev, config, candidate)) return candidate;
    }
    return null;
}

// The latest day within one occurrence of `day` that this phase runs. Bounded at a
// week, which is what keeps it inside the occurrence the form belongs to.
function lastRunWithin(ev, config, day) {
    let last = null;
    for (let ahead = 0; ahead <= OCCURRENCE_DAYS; ahead++) {
        const candidate = day + ahead * DAY_MS;
        if (runsOn(ev, config, candidate)) last = candidate;
    }
    return last;
}

// The officer forms posting on a given day.
//
// Named a day early so officers meet a question having been told it was coming,
// rather than finding it already posted at 00:00 with nothing having said so — the
// evening before is the part that was missing.
//
// Listed whatever last occurrence's answers say, because posting the form clears
// them: every form that arrives is a fresh question, even where the rows it times
// still carry an hour from the round before.
function formsOn(events = [], config = {}, now = new Date()) {
    const day = startOfUtcDay(now);
    return events.filter(ev => ev.notify === 'prompt' && ev.enabled !== false && runsOn(ev, config, day));
}

// Everything one audience needs to hear about a single day.
//
// `from` is where the timed events start being counted: the current moment for
// today, so a summary does not announce what has already happened, but the start
// of the day for tomorrow, where nothing has happened yet.
function dayContent(events, config, day, audience, from) {
    const mine = audience === 'leaders' ? isLeader : ev => !isLeader(ev);
    const start = from ?? new Date(day);
    const end = new Date(day + DAY_MS);

    const windows = windowsOn(events, config, new Date(day)).filter(mine);
    const moments = momentsIn(events, config, start, end).filter(({ ev }) => mine(ev));

    // Only the officers are told about either: they are the ones who can answer,
    // and members cannot act on them at all.
    const leading = audience === 'leaders';
    const awaiting = leading ? awaitingOn(events, config, new Date(day)) : [];
    const forms = leading ? formsOn(events, config, new Date(day)) : [];

    return {
        windows,
        moments,
        awaiting,
        forms,
        empty: !windows.length && !moments.length && !awaiting.length && !forms.length
    };
}

// What a summary says, at the moment it goes out.
//
// A summary only ever looked at the rest of today, so it fell silent as soon as
// the last event passed — leaving an evening one with nothing to say on most
// days. So when today is done it carries TOMORROW instead, which turns the last
// summary of the day into the useful one: what is coming, while there is still
// an evening to prepare for it.
//
// Tomorrow appears only when today is finished, so no two summaries in a day
// repeat each other.
function digestContent({ events = [], config = {}, now = new Date(), audience = 'everyone' }) {
    const today = startOfUtcDay(now);
    const rest = dayContent(events, config, today, audience, now);

    // Tomorrow's forms reach a day ahead, unlike everything else here, and do not
    // wait for a quiet day to be mentioned. Telling officers tonight that a
    // question arrives in the morning is the difference between an evening to
    // think about it and answering cold — and an officer digest is rarely empty,
    // so tying it to the preview below would mean they never heard in time.
    //
    // An unanswered form needs no such reach: `awaiting` now runs from the day the
    // form posts, so it is already being said every day between the two.
    const formsTomorrow = audience === 'leaders' ? formsOn(events, config, new Date(today + DAY_MS)) : [];

    const quiet = rest.empty && !formsTomorrow.length;
    const tomorrow = quiet ? dayContent(events, config, today + DAY_MS, audience) : null;

    return {
        ...rest,
        formsTomorrow,
        tomorrow: tomorrow && !tomorrow.empty ? tomorrow : null,
        // Genuinely nothing to say, in either direction. Still silent.
        empty: quiet && (!tomorrow || tomorrow.empty)
    };
}

// Which of the day's summaries carries the mention.
//
// One per day, not all of them: three pings a day is how a channel gets muted,
// which would defeat the summary entirely. The one that pings is the LAST that
// still lands before the day's first event — as late as possible, so it is
// fresh, while still being a heads-up rather than a recap.
//
// With nothing timed that day, or with every summary falling after the first
// event, the earliest one pings instead. A late heads-up beats none, and the
// event had its own reminder regardless.
//
// Returns "HH:MM", or null when the server has no summary times at all.
function pingingTime(events = [], config = {}, now = new Date()) {
    const times = (config.digestTimes ?? DEFAULT_DIGEST_TIMES).filter(t => TIME_REGEX.test(t)).sort();
    if (!times.length) return null;

    const day = startOfUtcDay(now);
    const [first] = momentsIn(events, config, new Date(day), new Date(day + DAY_MS));
    if (!first) return times[0];

    const ahead = times.filter(t => day + minutesInto(t) * 60000 < first.at.getTime());
    return ahead.length ? ahead.at(-1) : times[0];
}

const minutesInto = time => {
    const [h, m] = time.split(':').map(Number);
    return h * 60 + m;
};

module.exports = {
    windowsOn,
    momentsIn,
    awaitingOn,
    openQuestions,
    formsDue,
    formsOn,
    dayContent,
    digestContent,
    pingingTime,
    splitByAudience,
    runsOn,
    startOfUtcDay
};
