const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildDigest } = require('../../src/discord/ui/digest');
const { expandSeedSet } = require('../../src/domain/catalog');
const { digestContent, windowsOn } = require('../../src/domain/digest');

// 2026-09-07 is a Monday and rotation week 1, so Swordland is in its voting days.
const CONFIG = { channelId: 'c', startDate: '2026-09-01', cycleAnchorDate: '2026-09-07', defaultLead: 10 };

function seeded({ timed = false } = {}) {
    const events = expandSeedSet();
    if (timed) {
        for (const ev of events) {
            if (ev.timeSource === 'bear_1_time')
                Object.assign(ev, { time: '11:00', timeConfirmed: true, enabled: true });
            if (ev.timeSource?.startsWith('viking_'))
                Object.assign(ev, { time: '20:00', timeConfirmed: true, enabled: true });
        }
    }
    return events;
}

const at = iso => new Date(iso);
const fieldsOf = payload => Object.fromEntries(payload.embeds[0].toJSON().fields.map(f => [f.name, f.value]));

describe('digest', () => {
    describe('what is running', () => {
        test('names the windows open on the day', () => {
            const open = windowsOn(seeded(), CONFIG, at('2026-09-07T08:00:00Z'));
            assert.ok(open.some(ev => ev.phaseKey === 'vote'));
            assert.ok(
                open.every(ev => ev.notify === 'digest'),
                'only windows — a moment has its own reminder'
            );
        });

        test('respects rotation weeks', () => {
            // Swordland runs in weeks 1 and 3, so week 2 has no voting.
            const week2 = windowsOn(seeded(), CONFIG, at('2026-09-14T08:00:00Z'));
            assert.ok(!week2.some(ev => ev.presetKey === 'swordland_showdown'));
        });

        test('respects repeat_days, so a two-day window shows on both', () => {
            const day1 = windowsOn(seeded(), CONFIG, at('2026-09-07T08:00:00Z'));
            const day2 = windowsOn(seeded(), CONFIG, at('2026-09-08T08:00:00Z'));
            const day3 = windowsOn(seeded(), CONFIG, at('2026-09-09T08:00:00Z'));

            const voting = list => list.some(ev => ev.phaseKey === 'vote');
            assert.ok(voting(day1) && voting(day2), 'voting runs Monday and Tuesday');
            assert.ok(!voting(day3), 'and not Wednesday');
        });

        test('a disabled window drops out', () => {
            const events = seeded();
            for (const ev of events) if (ev.phaseKey === 'vote') ev.enabled = false;
            assert.ok(!windowsOn(events, CONFIG, at('2026-09-07T08:00:00Z')).some(ev => ev.phaseKey === 'vote'));
        });
    });

    describe('moments in the same digest', () => {
        test('lists what is still to come today, and not what has passed', () => {
            const events = seeded({ timed: true });
            const morning = digestContent({ events, config: CONFIG, now: at('2026-09-07T08:00:00Z') });
            const evening = digestContent({ events, config: CONFIG, now: at('2026-09-07T18:00:00Z') });

            assert.ok(
                morning.moments.some(m => m.ev.phaseKey === 'bear_1'),
                'Bear Trap is at 11:00'
            );
            assert.ok(!evening.moments.some(m => m.ev.phaseKey === 'bear_1'), 'by 18:00 it has been and gone');
        });

        // The digest reports the event time, not the ping time: it answers "when
        // is it", the same question /today answers.
        test('shows the event time rather than the reminder time', () => {
            const events = seeded({ timed: true });
            const { moments } = digestContent({ events, config: CONFIG, now: at('2026-09-07T08:00:00Z') });
            const bear = moments.find(m => m.ev.phaseKey === 'bear_1');
            assert.equal(bear.at.toISOString(), '2026-09-07T11:00:00.000Z', 'not 10:50');
        });
    });

    describe('audiences', () => {
        const events = seeded();

        test('members do not get officer work', () => {
            const { windows } = digestContent({ events, config: CONFIG, now: at('2026-09-09T08:00:00Z') });
            assert.ok(!windows.some(ev => ev.audience === 'leaders'));
        });

        test('leaders get only theirs', () => {
            const { windows } = digestContent({
                events,
                config: CONFIG,
                now: at('2026-09-09T08:00:00Z'),
                audience: 'leaders'
            });
            assert.ok(windows.length > 0);
            assert.ok(windows.every(ev => ev.audience === 'leaders'));
        });

        // A server with no officer channel must not simply lose the leader items.
        test('with no officer channel, leader work rides along marked', () => {
            const payload = buildDigest({
                events,
                config: CONFIG,
                now: at('2026-09-09T08:00:00Z'),
                leaderFallback: true
            });
            const fields = fieldsOf(payload);
            assert.match(fields['🎖️ For leaders'], /Leader operation/);
            assert.doesNotMatch(fields['🔄 Running now'], /Leader operation/);
        });

        test('with an officer channel, the member digest leaves them out', () => {
            const payload = buildDigest({ events, config: CONFIG, now: at('2026-09-09T08:00:00Z') });
            assert.ok(!Object.keys(fieldsOf(payload)).includes('🎖️ For leaders'));
        });
    });

    describe('what it renders', () => {
        test('a window shows what to do, since it has no time to show', () => {
            const payload = buildDigest({ events: seeded(), config: CONFIG, now: at('2026-09-07T08:00:00Z') });
            assert.match(fieldsOf(payload)['🔄 Running now'], /Swordland Showdown — Voting/);
            assert.match(fieldsOf(payload)['🔄 Running now'], /> Cast your vote on the legion battle times!/);
        });

        test('a quiet day produces nothing at all', () => {
            // Week 2, nothing seeded runs: three "nothing is happening" messages a
            // day is how a channel teaches people to stop reading it.
            const payload = buildDigest({ events: seeded(), config: CONFIG, now: at('2026-09-16T08:00:00Z') });
            assert.equal(payload, null);
        });

        test('the officer digest is titled and coloured for them', () => {
            const payload = buildDigest({
                events: seeded(),
                config: CONFIG,
                now: at('2026-09-09T08:00:00Z'),
                audience: 'leaders'
            });
            assert.equal(payload.embeds[0].toJSON().title, '🎖️ Today, for officers');
        });

        test('it fits inside Discord embed limits on the busiest day', () => {
            // Saturday of week 4: KvK, castle battle, triage and a leader phase.
            const payload = buildDigest({
                events: seeded({ timed: true }),
                config: CONFIG,
                now: at('2026-10-03T00:30:00Z'),
                leaderFallback: true
            });
            const embed = payload.embeds[0].toJSON();
            for (const field of embed.fields) {
                assert.ok(field.value.length <= 1024, `field "${field.name}" is ${field.value.length} chars`);
            }
            assert.ok(JSON.stringify(embed).length <= 6000);
        });
    });
});

describe('an unanswered form', () => {
    // Silence is the correct behaviour when nobody has set a time, but silence
    // with no explanation looks like the bot is broken. This is the explanation.
    test('is named in the officer digest on the day it would have run', () => {
        const { awaitingOn } = require('../../src/domain/digest');
        // Sunday of week 1: the Swordland battles, still untimed.
        const waiting = awaitingOn(seeded(), CONFIG, at('2026-09-13T08:00:00Z'));
        assert.deepEqual(
            waiting.map(ev => ev.phaseKey),
            ['battle_legion_1', 'battle_legion_2']
        );
    });

    // The measured gap this fixed: keyed to the battle's day, Swordland's
    // Wednesday form went unmentioned on the Wednesday and was first raised on
    // the SATURDAY — three days of silence, and no evening left to chase it.
    describe('is chased every day the question is open', () => {
        const { awaitingOn } = require('../../src/domain/digest');
        const waitingOn = date => awaitingOn(seeded(), CONFIG, at(`${date}T08:00:00Z`)).map(ev => ev.phaseKey);

        // Week 1: form Wednesday the 9th, battles Sunday the 13th.
        test('from the day the form posts', () => {
            assert.deepEqual(waitingOn('2026-09-09'), ['battle_legion_1', 'battle_legion_2']);
        });

        test('through every day in between — Thursday and Friday were silent before', () => {
            for (const day of ['2026-09-10', '2026-09-11', '2026-09-12']) {
                assert.ok(waitingOn(day).includes('battle_legion_1'), day);
                assert.ok(waitingOn(day).includes('battle_legion_2'), day);
            }
        });

        test('but not before anyone has been asked', () => {
            // Monday and Tuesday: voting is still running, the form has not posted,
            // and there is nothing an officer could answer yet.
            assert.deepEqual(waitingOn('2026-09-07'), []);
            assert.deepEqual(waitingOn('2026-09-08'), []);
        });

        test('and not once the event it timed is past', () => {
            // Monday of week 2. Sunday's battles are gone; chasing them now would
            // be nagging about an occurrence nobody can do anything about.
            const monday = waitingOn('2026-09-14');
            assert.ok(!monday.includes('battle_legion_1'), 'Sunday is behind us');
            assert.ok(!monday.includes('battle_legion_2'));
        });

        // One form, one phase that runs on two days. Closing the question at the
        // FIRST run left the days between with nobody told the second had no time.
        //
        // Constructed, because no seeded timed phase spans two days any more —
        // Viking used to, and splitting it into a Tuesday and a Thursday phase
        // removed the last example. The behaviour is still in `lastRunWithin`, so
        // the coverage stays rather than going with the catalog entry.
        test('stays open for the last day a phase runs, not the first', () => {
            const form = {
                id: 'f',
                name: 'Form',
                groupId: 'g',
                presetKey: 'p',
                notify: 'prompt',
                type: 'weekly',
                days: [1], // Monday
                time: '00:00',
                enabled: true,
                timeConfirmed: true,
                collects: ['raid_time']
            };
            const raid = {
                id: 'r',
                name: 'Raid',
                groupId: 'g',
                presetKey: 'p',
                notify: 'reminder',
                type: 'weekly',
                days: [2, 4], // Tuesday AND Thursday, from the one answer
                time: '12:00',
                timeSource: 'raid_time',
                timeConfirmed: false,
                enabled: false
            };
            const pair = [form, raid];
            const open = day => awaitingOn(pair, CONFIG, at(`${day}T08:00:00Z`)).length > 0;

            for (const day of ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17']) {
                assert.ok(open(day), `${day} — Thursday's raid still has no time`);
            }
            assert.ok(!open('2026-09-18'), 'and closes once Thursday is past');
        });

        // Sanctuary's form is Thursday and its battle Friday, so its window closes
        // while Swordland's is still open — each is bounded by its own event.
        test('each event is bounded by its own dates, not by the longest', () => {
            assert.ok(waitingOn('2026-09-11').includes('battle_1'), 'named on the Friday itself');
            assert.ok(!waitingOn('2026-09-12').includes('battle_1'), 'and dropped once Friday is past');
        });
    });

    test('says plainly that nothing will be sent', () => {
        const payload = buildDigest({
            events: seeded(),
            config: CONFIG,
            now: at('2026-09-13T08:00:00Z'),
            audience: 'leaders'
        });
        assert.match(fieldsOf(payload)['🗳️ Waiting on a time from you'], /No reminder is sent for these/);
    });

    test('drops out once the time is set', () => {
        const { awaitingOn } = require('../../src/domain/digest');
        const events = seeded();
        for (const ev of events) {
            if (ev.timeSource?.startsWith('legion_')) Object.assign(ev, { timeConfirmed: true, enabled: true });
        }
        assert.deepEqual(awaitingOn(events, CONFIG, at('2026-09-13T08:00:00Z')), []);
    });

    // Bear Trap's time is asked for once in the panel. Repeating it here every
    // other day would be nagging about something already on screen.
    test('ignores setup times, which belong in the panel', () => {
        const { awaitingOn } = require('../../src/domain/digest');
        const waiting = awaitingOn(seeded(), CONFIG, at('2026-09-13T08:00:00Z'));
        assert.ok(!waiting.some(ev => ev.presetKey === 'bear_trap'));
    });

    test('members are never shown it — they cannot act on it', () => {
        const { digestContent } = require('../../src/domain/digest');
        const members = digestContent({ events: seeded(), config: CONFIG, now: at('2026-09-13T08:00:00Z') });
        assert.deepEqual(members.awaiting, []);
    });
});

// A summary used to look only at the rest of today, so it fell silent the moment
// the last event passed — two of three configured times said nothing on a normal
// day. When today is done it now carries tomorrow instead.
describe('the evening summary', () => {
    const noon = {
        id: 'e',
        name: 'Bear Trap',
        emoji: '🐻',
        type: 'daily',
        time: '12:00',
        days: [],
        enabled: true,
        timeConfirmed: true,
        notify: 'reminder',
        leadOverride: 10
    };
    const plain = { ...CONFIG, events: [noon] };
    const contentAt = t => digestContent({ events: [noon], config: plain, now: at(`2026-09-25T${t}:00Z`) });

    test('the case that prompted this: a summary after the day’s only event still posts', () => {
        const evening = contentAt('20:00');
        assert.equal(evening.moments.length, 0, 'nothing left today');
        assert.equal(evening.empty, false, 'but it is not empty');
        assert.equal(evening.tomorrow.moments.length, 1, 'because tomorrow has the next one');
    });

    test('a summary before the event says nothing about tomorrow', () => {
        const morning = contentAt('08:00');
        assert.equal(morning.moments.length, 1);
        assert.equal(morning.tomorrow, null, 'so no two summaries in a day repeat each other');
    });

    // Tomorrow is a whole day, not "from this time tomorrow" — an 08:00 event
    // must appear in a summary sent at 20:00 tonight.
    test('tomorrow covers the whole day, not from the current hour', () => {
        const early = { ...noon, time: '08:00' };
        const { tomorrow } = digestContent({
            events: [early],
            config: { ...CONFIG, events: [early] },
            now: at('2026-09-25T20:00:00Z')
        });
        assert.equal(tomorrow.moments.length, 1);
        assert.equal(tomorrow.moments[0].at.toISOString(), '2026-09-26T08:00:00.000Z');
    });

    test('a day with nothing either side is still silent', () => {
        const never = { ...noon, type: 'weekly', days: [1] }; // Mondays only
        const config = { ...CONFIG, events: [never] };
        // Wednesday: not today, not tomorrow.
        const payload = buildDigest({ events: [never], config, now: at('2026-09-23T20:00:00Z') });
        assert.equal(payload, null, 'the quiet-day guarantee survives');
    });

    test('says today is finished rather than showing an empty agenda', () => {
        const payload = buildDigest({ events: [noon], config: plain, now: at('2026-09-25T20:00:00Z') });
        const embed = payload.embeds[0].toJSON();

        assert.match(embed.description, /Nothing left today/);
        assert.match(fieldsOf(payload)['🌅 Tomorrow'], /Bear Trap/);
    });

    test('tomorrow keeps to its audience', () => {
        const leaderOnly = { ...noon, audience: 'leaders' };
        const config = { ...CONFIG, events: [leaderOnly] };

        const members = digestContent({ events: [leaderOnly], config, now: at('2026-09-25T20:00:00Z') });
        assert.equal(members.tomorrow, null, 'officer work is not previewed to members');

        const leaders = digestContent({
            events: [leaderOnly],
            config,
            now: at('2026-09-25T20:00:00Z'),
            audience: 'leaders'
        });
        assert.equal(leaders.tomorrow.moments.length, 1);
    });

    // Telling officers tonight beats telling them on the morning of: it is the
    // difference between an evening to sort it out and a scramble. This must NOT
    // depend on today being quiet — an officer digest rarely is, so tying it to
    // the tomorrow preview would mean they never heard until the morning of.
    test('warns officers on a BUSY day, not only on a quiet one', () => {
        // Thursday of week 1: the Championship leader operation runs (Wed-Fri), so
        // the officer digest has something to say and there is no tomorrow preview
        // to hide the warning in. Sunday's Swordland battles are still untimed.
        //
        // This used to use the Saturday, back when the Championship was believed to
        // run Wed-Sun. It ends Friday, so the Saturday is quiet and would have
        // proved the opposite of the point.
        const thursday = digestContent({
            events: seeded(),
            config: CONFIG,
            now: at('2026-09-10T22:00:00Z'),
            audience: 'leaders'
        });

        assert.ok(thursday.windows.length, 'today is not quiet, so there is no tomorrow preview');
        assert.equal(thursday.tomorrow, null);
        assert.ok(
            thursday.awaiting.some(ev => ev.phaseKey === 'battle_legion_1'),
            'and yet the unanswered form is still named'
        );
    });

    test('members are not shown tomorrow’s unanswered forms either', () => {
        const members = digestContent({ events: seeded(), config: CONFIG, now: at('2026-09-12T22:00:00Z') });
        assert.deepEqual(members.awaiting, [], 'they cannot act on it');
    });

    test('a phase whose question is open on several days is listed once each day', () => {
        const leaders = digestContent({
            events: seeded(),
            config: CONFIG,
            now: at('2026-09-13T08:00:00Z'),
            audience: 'leaders'
        });
        const keys = leaders.awaiting.map(ev => ev.id);
        assert.equal(new Set(keys).size, keys.length);
    });
});

// Before this, a form simply appeared at 00:00 with nothing having said it was
// coming — the one thing an officer needed the evening before.
describe('a form arriving tomorrow', () => {
    const { formsOn } = require('../../src/domain/digest');
    const leadersAt = iso => digestContent({ events: seeded(), config: CONFIG, now: at(iso), audience: 'leaders' });

    test('is named the evening before', () => {
        // Tuesday of week 1. Swordland's form posts Wednesday.
        const tuesday = leadersAt('2026-09-08T22:00:00Z');
        assert.deepEqual(
            tuesday.formsTomorrow.map(ev => ev.phaseKey),
            ['registration_prompt']
        );
    });

    test('and says so even when today is busy', () => {
        const payload = buildDigest({
            events: seeded(),
            config: CONFIG,
            now: at('2026-09-08T22:00:00Z'),
            audience: 'leaders'
        });
        // Voting runs Monday and Tuesday, so there is no quiet-day preview to
        // hide behind: the heads-up has to stand on its own.
        assert.equal(leadersAt('2026-09-08T22:00:00Z').tomorrow, null);
        assert.match(fieldsOf(payload)['📋 A form arrives tomorrow'], /Set the legion times/);
    });

    test('is not shown to members, who cannot answer it', () => {
        const members = digestContent({ events: seeded(), config: CONFIG, now: at('2026-09-08T22:00:00Z') });
        assert.deepEqual(members.formsTomorrow, []);
        assert.deepEqual(members.forms, []);
    });

    test('is still named on its own day, because the form scrolls away', () => {
        const wednesday = buildDigest({
            events: seeded(),
            config: CONFIG,
            now: at('2026-09-09T20:00:00Z'),
            audience: 'leaders'
        });
        assert.match(fieldsOf(wednesday)['📋 Form posted today'], /Set the legion times/);
    });

    test('a day with no form due says nothing about one', () => {
        // Monday: nothing posts Tuesday, and the officer digest is silent — a
        // heads-up must not be what gives an otherwise empty day something to say.
        assert.deepEqual(formsOn(seeded(), CONFIG, at('2026-09-08T08:00:00Z')), []);
        assert.deepEqual(leadersAt('2026-09-07T08:00:00Z').formsTomorrow, []);
        assert.equal(
            buildDigest({ events: seeded(), config: CONFIG, now: at('2026-09-07T08:00:00Z'), audience: 'leaders' }),
            null
        );
    });

    // Without an officer channel, leader content rides along in the main channel.
    // The heads-up is the piece that is worthless late, so it has to ride too.
    test('rides along when there is no officer channel', () => {
        const payload = buildDigest({
            events: seeded(),
            config: CONFIG,
            now: at('2026-09-08T22:00:00Z'),
            leaderFallback: true
        });
        assert.match(fieldsOf(payload)['🎖️ For leaders'], /form arrives tomorrow/);
    });
});

// One summary a day carries the mention, and it lands before the day starts.
// Three pings a day is how a channel gets muted, which would defeat the summary
// entirely; a ping after the first event has already happened is a recap.
describe('which summary pings', () => {
    const { pingingTime } = require('../../src/domain/digest');

    const timed = t => ({
        id: `e-${t}`,
        name: `Event ${t}`,
        emoji: '📌',
        type: 'daily',
        time: t,
        days: [],
        enabled: true,
        timeConfirmed: true,
        notify: 'reminder',
        leadOverride: 0
    });
    const day = at('2026-09-25T00:00:00Z');
    const ping = (events, digestTimes) => pingingTime(events, { startDate: '2026-09-01', digestTimes }, day);

    test('the latest one that still beats the first event', () => {
        assert.equal(ping([timed('12:00')]), '08:00', 'not 01:00 — as late as possible while still ahead');
    });

    test('an earlier event pulls it earlier', () => {
        assert.equal(ping([timed('07:00')]), '01:00');
    });

    test('the first event of the day is what counts, not the last', () => {
        assert.equal(ping([timed('20:00'), timed('09:00')]), '08:00');
    });

    test('a day with nothing timed pings the first summary', () => {
        assert.equal(ping([]), '01:00');
    });

    // A late heads-up beats none: the rest of the day is still ahead, and the
    // event had its own reminder regardless.
    test('an event before every summary still gets one ping', () => {
        assert.equal(ping([timed('00:30')]), '01:00');
    });

    test('it respects times a server has set itself', () => {
        assert.equal(ping([timed('12:00')], ['06:00', '18:00']), '06:00');
        assert.equal(ping([timed('05:00')], ['06:00', '18:00']), '06:00', 'falls back to the earliest');
    });

    test('a server with the summary off has nothing to ping', () => {
        assert.equal(ping([timed('12:00')], []), null);
    });

    test('a nonsense time is ignored rather than chosen', () => {
        assert.equal(ping([timed('12:00')], ['lunchtime', '09:00']), '09:00');
    });

    // Windows have no instant, so they cannot pull the ping earlier.
    test('an all-day window does not count as the first event', () => {
        const window = { ...timed('12:00'), notify: 'digest' };
        assert.equal(ping([window]), '01:00', 'nothing timed, so the first summary pings');
    });
});

// /today used to assemble its own list from firesInRange and drifted from the
// summary in three ways: tomorrow's all-day phases were invisible, officer forms
// were shown to members as 00:00 appointments, and leader-only tasks were shown
// to everyone. It renders dayContent now — the same function the summary uses.
describe('/today', () => {
    const { buildTodayList } = require('../../src/discord/ui/today');

    // Anchored so rotation week 3 begins Monday 28 September.
    const CFG = {
        channelId: 'c',
        startDate: '2026-09-01',
        cycleAnchorDate: '2026-09-14',
        defaultLead: 10,
        leaderRole: 'officers'
    };
    const timed = () => {
        const events = expandSeedSet();
        for (const ev of events) {
            if (ev.timeSource === 'bear_1_time')
                Object.assign(ev, { time: '11:00', timeConfirmed: true, enabled: true });
        }
        return events;
    };
    const fields = (now, opts) =>
        Object.fromEntries(
            buildTodayList({ ...CFG, events: timed() }, now, opts)
                .embeds[0].toJSON()
                .fields.map(f => [f.name, f.value])
        );

    // The reported case: Sunday evening, week 3 starting the next day.
    test('tomorrow lists all-day phases, not just timed ones', () => {
        const tomorrow = fields(at('2026-09-27T18:00:00Z'))['🌅 Tomorrow'];

        assert.match(tomorrow, /Swordland Showdown — Voting/);
        assert.match(tomorrow, /Tri-Alliance Clash — Voting/);
        assert.doesNotMatch(tomorrow, /Nothing scheduled/);
    });

    test('an officer form is never shown as an event', () => {
        // Tuesday: both legion-time forms are due on Wednesday.
        const shown = Object.values(fields(at('2026-09-29T12:00:00Z'))).join('\n');
        assert.doesNotMatch(shown, /Set the legion times/);
        assert.doesNotMatch(shown, /Set the battle time/);
    });

    test('leader-only phases are hidden from members', () => {
        const shown = Object.values(fields(at('2026-09-29T12:00:00Z'))).join('\n');
        assert.doesNotMatch(shown, /Registration day 1/, 'Sanctuary registration is officer work');
    });

    // In a field of their own rather than mixed into the day's list. Mixed in, a
    // leader on an eight-battle Friday produced a 1066-character field against
    // Discord's 1024 and /today threw — see the limit test in discordLimits.
    test('and shown to a leader, in their own section', () => {
        const shown = fields(at('2026-09-29T12:00:00Z'), { isLeader: true });

        assert.match(shown['🎖️ For officers'], /Registration day 1/);
        assert.doesNotMatch(shown['🌅 Tomorrow'], /Registration day 1/, 'not duplicated into the day');
    });

    // Tomorrow's forms are the reason an officer can plan their evening; members
    // still never see them, which is what the test above pins.
    test('a leader sees tomorrow’s form, as a form', () => {
        const officers = fields(at('2026-09-29T12:00:00Z'), { isLeader: true })['🎖️ For officers'];

        assert.match(officers, /\*\*Tomorrow\*\*/, 'and which day it belongs to');
        assert.match(officers, /📋 \*\*Swordland Showdown — Set the legion times\*\* — 00:00 UTC/);
    });

    test('a member never gets an officer section at all', () => {
        assert.ok(!Object.hasOwn(fields(at('2026-09-29T12:00:00Z')), '🎖️ For officers'));
    });

    test('an outstanding time is a standing list, not printed under both days', () => {
        // Thursday of week 3: Wednesday's form is unanswered and Sunday's battles
        // are what it blocks — neither day owns it.
        const shown = fields(at('2026-10-01T12:00:00Z'), { isLeader: true });
        const waiting = shown['🗳️ Waiting on a time from officers'];

        assert.match(waiting, /Battle — Legion 1/);
        assert.doesNotMatch(shown['📅 Today (remaining)'], /Battle — Legion 1/);
        assert.doesNotMatch(shown['🌅 Tomorrow'], /Battle — Legion 1/);
    });

    test('members are not asked for a time they cannot set', () => {
        const shown = fields(at('2026-10-01T12:00:00Z'));
        assert.ok(!Object.hasOwn(shown, '🗳️ Waiting on a time from officers'));
    });

    test('an event already past is not listed as still to come', () => {
        const today = fields(at('2026-09-29T18:00:00Z'))['📅 Today (remaining)'];
        assert.doesNotMatch(today, /Bear Trap/, 'the 11:00 run has been and gone');
    });

    // The property that stops the two drifting again.
    test('it agrees with the daily summary for the same day and audience', () => {
        const now = at('2026-09-29T06:00:00Z');
        const events = timed();
        const summary = digestContent({ events, config: { ...CFG, events }, now });
        const today = fields(now)['📅 Today (remaining)'];

        // Compared on the rendered name, which is what both actually put on screen.
        for (const ev of summary.windows) {
            assert.ok(today.includes(ev.name), `the summary lists "${ev.name}" but /today does not`);
        }
        for (const { ev } of summary.moments) {
            assert.ok(today.includes(ev.name), `the summary lists "${ev.name}" but /today does not`);
        }
        assert.ok(summary.windows.length + summary.moments.length > 0, 'a day with nothing proves nothing');
    });
});
