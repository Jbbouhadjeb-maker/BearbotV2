// A catalog phase's editor shows only what is the admin's to change.
//
// The full editor was built for hand-made events. Reused for a catalog phase it
// offered nine controls: changing the **type**, the **weekday** or the **rotation
// weeks** desyncs the event from the game, **Name / Time** is overwritten by the
// next officer form, and **Delete** removes one phase leaving a broken event.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildEventEditor } = require('../../src/discord/ui/eventEditor');
const { expandSeedSet } = require('../../src/domain/catalog');
const { phaseFacts, whenItRuns } = require('../../src/domain/phaseFacts');

// One expansion shared by the config and the lookups: a phase only knows which
// form times it through its groupId, so two separate expansions would not match.
// Nothing here mutates, so sharing is safe.
const EVENTS = expandSeedSet();
const CONFIG = () => ({ events: EVENTS, defaultLead: 10 });
const phase = key => EVENTS.find(ev => ev.phaseKey === key);

const controls = (ev, config = CONFIG()) =>
    buildEventEditor(ev, config).components.flatMap(row => row.toJSON().components.map(c => c.label ?? c.placeholder));

const ids = (ev, config = CONFIG()) =>
    buildEventEditor(ev, config).components.flatMap(row =>
        row.toJSON().components.map(c => c.custom_id.split(':').pop())
    );

describe('editing a catalog phase', () => {
    // The specific controls that break a seeded event.
    test('offers nothing that would desync it from the game', () => {
        for (const key of ['battle_legion_1', 'vote', 'bear_1', 'rewards']) {
            const offered = ids(phase(key));
            for (const forbidden of ['type', 'days', 'weeks', 'interval', 'delete']) {
                assert.ok(!offered.includes(forbidden), `${key} still offers ${forbidden}`);
            }
        }
    });

    test('offers the lead, the wording and on/off', () => {
        const offered = ids(phase('battle_legion_1'));
        assert.deepEqual(offered, ['lead', 'message', 'toggle', 'done']);
    });

    // A hand-made event is nobody's but the admin's, so it keeps everything.
    test('a hand-built event is untouched', () => {
        const own = { id: 'a', name: 'Arena', emoji: '⚔️', type: 'weekly', time: '20:00', days: [1], enabled: true };
        const offered = ids(own);

        for (const expected of ['type', 'emoji', 'lead', 'days', 'nametime', 'delete']) {
            assert.ok(offered.includes(expected), `hand-built event lost ${expected}`);
        }
    });

    describe('where the time comes from', () => {
        test('a per-occurrence time is not typed here, and says who sets it', () => {
            const ev = phase('battle_legion_1');
            assert.ok(!ids(ev).includes('nametime'), 'typing it would be overwritten next occurrence');
            assert.match(phaseFacts(ev, CONFIG()), /Set by the officer form on Wednesday/);
            assert.match(phaseFacts(ev, CONFIG()), /Nothing is sent until leaders answer it/);
        });

        test('a time the alliance supplies once IS typed here', () => {
            const ev = phase('bear_1');
            assert.ok(ids(ev).includes('nametime'));
            assert.match(controls(ev).join(' '), /Set the time/);
            assert.match(phaseFacts(ev, CONFIG()), /Waiting for a time from you/);
        });

        test('a game-fixed time is stated as fixed', () => {
            assert.match(phaseFacts(phase('battle_window'), CONFIG()), /10:00 UTC\*\* — fixed by the game/);
        });

        // Sanctuary's reward window follows whichever battle is LAST, so it has no
        // single answer to point at. It used to read "fixed by the game", which was
        // simply untrue.
        test('a time taken from the last of several says so, with its offset', () => {
            assert.match(
                phaseFacts(phase('rewards'), CONFIG()),
                /Set from the last battle of the day, plus 30 minutes/
            );
        });
    });

    describe('phases with no time of their own', () => {
        test('a window has no lead to set, and says why', () => {
            const ev = phase('vote');
            assert.ok(!ids(ev).includes('lead'), 'a window has no instant to lead up to');
            assert.match(phaseFacts(ev, CONFIG()), /No set time — it runs all day/);
        });

        test('a form says it is a form, not a reminder', () => {
            const ev = phase('registration_prompt');
            assert.ok(!ids(ev).includes('lead'));
            assert.match(phaseFacts(ev, CONFIG()), /Posts the officer form at this time\. Not a reminder/);
        });
    });

    describe('stating when it runs', () => {
        test('one weekday reads in full, several abbreviate', () => {
            assert.match(whenItRuns(phase('battle_legion_1')), /^Sunday, rotation weeks 1 and 3$/);
            // Constructed: Viking was the last seeded phase on two days, and it now
            // has one phase per day so each run can have its own hour.
            assert.equal(
                whenItRuns({ type: 'cycle', days: [2, 4], cycleWeeks: [2, 4] }),
                'Tue and Thu, rotation weeks 2 and 4'
            );
        });

        test('an interval states its spacing', () => {
            assert.equal(whenItRuns(phase('bear_1')), 'every 48 hours');
        });

        test('a weekly event in all four rotation weeks says every week', () => {
            // Sanctuary is weekly, so it carries no rotation weeks at all.
            assert.equal(whenItRuns(phase('registration_1')), 'Wednesday');
        });
    });

    // Every editor still has to fit: Discord allows 5 rows of 5.
    test('every seeded phase fits in one message', () => {
        for (const ev of expandSeedSet()) {
            const rows = buildEventEditor(ev, CONFIG()).components;
            assert.ok(rows.length <= 5, `${ev.name} needs ${rows.length} rows`);
            for (const row of rows) {
                assert.ok(row.toJSON().components.length <= 5, `${ev.name} has a row over 5`);
            }
        }
    });
});
