const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { nextFireAfter, firesInRange } = require('../../src/domain/schedule');

const UTC = { timezone: 'UTC', startDate: '2026-09-01' };
const at = iso => new Date(iso);
const iso = d => (d ? d.toISOString() : d);

function ev(props) {
    // `leadOverride` is the field the scheduler reads; `lead` is the pre-007
    // column. Fixtures carry both so they look like a persisted row.
    const lead = props?.leadOverride ?? props?.lead ?? 0;
    return {
        leadOverride: lead,
        id: 'e',
        name: 'E',
        emoji: '📌',
        type: 'daily',
        time: '12:00',
        lead: 0,
        days: [],
        date: null,
        enabled: true,
        ...props
    };
}

describe('nextFireAfter — daily', () => {
    test('later today when the reminder time has not passed', () => {
        assert.equal(
            iso(nextFireAfter(ev({ time: '12:00', lead: 10 }), UTC, at('2026-09-15T08:00Z'))),
            '2026-09-15T11:50:00.000Z'
        );
    });

    test('tomorrow when the reminder time has passed', () => {
        assert.equal(
            iso(nextFireAfter(ev({ time: '12:00' }), UTC, at('2026-09-15T13:00Z'))),
            '2026-09-16T12:00:00.000Z'
        );
    });

    test('is strictly after the given instant', () => {
        assert.equal(
            iso(nextFireAfter(ev({ time: '12:00' }), UTC, at('2026-09-15T12:00Z'))),
            '2026-09-16T12:00:00.000Z'
        );
    });

    test('a lead crossing midnight fires the evening before', () => {
        assert.equal(
            iso(nextFireAfter(ev({ time: '00:05', lead: 10 }), UTC, at('2026-09-15T12:00Z'))),
            '2026-09-15T23:55:00.000Z'
        );
    });

    test('rolls over the year boundary', () => {
        assert.equal(
            iso(nextFireAfter(ev({ time: '00:30' }), UTC, at('2026-12-31T23:00Z'))),
            '2027-01-01T00:30:00.000Z'
        );
    });

    // Kingshot's server time is UTC, so a stored time IS the time it fires.
    // A leftover `timezone` on an old config must not change that.
    test('times are UTC, and a legacy timezone field is ignored', () => {
        const legacy = { timezone: 'Asia/Jakarta' };
        assert.equal(
            iso(nextFireAfter(ev({ time: '20:00' }), legacy, at('2026-09-15T08:00Z'))),
            '2026-09-15T20:00:00.000Z'
        );
    });

    test('disabled events never fire', () => {
        assert.equal(nextFireAfter(ev({ enabled: false }), UTC, at('2026-09-15T08:00Z')), null);
    });

    test('invalid times never fire', () => {
        for (const time of ['24:00', '12:60', 'noon', '', undefined]) {
            assert.equal(nextFireAfter(ev({ time }), UTC, at('2026-09-15T08:00Z')), null, `time=${time}`);
        }
    });
});

describe('nextFireAfter — weekly', () => {
    test('next selected weekday', () => {
        // 2026-09-15 is a Tuesday; days = Thu(4)
        assert.equal(
            iso(nextFireAfter(ev({ type: 'weekly', days: [4] }), UTC, at('2026-09-15T08:00Z'))),
            '2026-09-17T12:00:00.000Z'
        );
    });

    test('same day when the time has not passed', () => {
        assert.equal(
            iso(nextFireAfter(ev({ type: 'weekly', days: [2] }), UTC, at('2026-09-15T08:00Z'))),
            '2026-09-15T12:00:00.000Z'
        );
    });

    test('wraps to next week', () => {
        assert.equal(
            iso(nextFireAfter(ev({ type: 'weekly', days: [2] }), UTC, at('2026-09-15T13:00Z'))),
            '2026-09-22T12:00:00.000Z'
        );
    });

    test('no days selected never fires', () => {
        assert.equal(nextFireAfter(ev({ type: 'weekly', days: [] }), UTC, at('2026-09-15T08:00Z')), null);
    });

    // The weekday belongs to the EVENT, not to the ping. A Wednesday 00:05 event
    // with a 10-minute lead is announced on Tuesday evening. This was wrong until
    // the rules were reformulated to walk event days: the reminder used to land on
    // Wednesday 23:55, a day late for an event that had already happened.
    test('a lead crossing midnight fires on the previous evening', () => {
        const got = nextFireAfter(
            ev({ type: 'weekly', days: [3], time: '00:05', lead: 10 }),
            UTC,
            at('2026-09-15T08:00Z')
        );
        assert.equal(iso(got), '2026-09-15T23:55:00.000Z', 'Tuesday night, for the Wednesday event');
    });

    // A fire that lands the day before its event day left the scan window a day
    // short: standing exactly on one fire, the next qualifying event day sat one
    // past the end of it, so nextFireAfter returned null and firesInRange stopped
    // after a single fire — 1 over three months instead of 13. Sanctuary's 00:00
    // registration reminders are exactly this shape.
    test('a midnight-crossing lead keeps recurring, not just once', () => {
        const wednesdayMidnight = ev({ type: 'weekly', days: [3], time: '00:00', lead: 15 });

        assert.equal(
            iso(nextFireAfter(wednesdayMidnight, UTC, at('2026-09-01T23:45Z'))),
            '2026-09-08T23:45:00.000Z',
            'standing exactly on a fire still finds the next one'
        );
        assert.equal(
            firesInRange(wednesdayMidnight, UTC, at('2026-09-01T00:00Z'), at('2026-12-01T00:00Z')).length,
            13,
            'a weekly event fires weekly across three months'
        );
    });

    test('a lead that does not cross midnight is unaffected', () => {
        assert.equal(
            iso(
                nextFireAfter(ev({ type: 'weekly', days: [3], time: '20:00', lead: 15 }), UTC, at('2026-09-15T08:00Z'))
            ),
            '2026-09-16T19:45:00.000Z'
        );
    });

    test('a cycle event reads its rotation week from the event day, not the ping', () => {
        // 2026-09-21 is a Monday in rotation week 3; a 00:05 event with a 10-minute
        // lead is announced on Sunday the 20th, which sits in week 2.
        const cfg = { startDate: '2026-09-01', cycleAnchorDate: '2026-09-07' };
        const got = nextFireAfter(
            ev({ type: 'cycle', days: [1], cycleWeeks: [3], time: '00:05', lead: 10 }),
            cfg,
            at('2026-09-15T08:00Z')
        );
        assert.equal(iso(got), '2026-09-20T23:55:00.000Z');
    });
});

describe('nextFireAfter — interval', () => {
    const cfg = { timezone: 'UTC', startDate: '2026-09-01' };

    test('anchor in the past steps forward in whole intervals', () => {
        // 2026-09-01 12:00 + 48h*7 = 2026-09-15 12:00
        assert.equal(
            iso(nextFireAfter(ev({ type: 'interval', intervalHours: 48 }), cfg, at('2026-09-15T08:00Z'))),
            '2026-09-15T12:00:00.000Z'
        );
    });

    test('anchor in the future returns the anchor itself', () => {
        assert.equal(
            iso(nextFireAfter(ev({ type: 'interval', intervalHours: 48, lead: 10 }), cfg, at('2026-08-01T00:00Z'))),
            '2026-09-01T11:50:00.000Z'
        );
    });

    test('non-day intervals (36h) alternate time of day', () => {
        const fires = firesInRange(
            ev({ type: 'interval', intervalHours: 36 }),
            cfg,
            at('2026-09-01T00:00Z'),
            at('2026-09-05T00:00Z')
        );
        assert.deepEqual(fires.map(iso), [
            '2026-09-01T12:00:00.000Z',
            '2026-09-03T00:00:00.000Z',
            '2026-09-04T12:00:00.000Z'
        ]);
    });

    test('6h interval', () => {
        const fires = firesInRange(
            ev({ type: 'interval', intervalHours: 6 }),
            cfg,
            at('2026-09-15T00:00Z'),
            at('2026-09-16T00:00Z')
        );
        assert.deepEqual(fires.map(iso), [
            '2026-09-15T00:00:00.000Z',
            '2026-09-15T06:00:00.000Z',
            '2026-09-15T12:00:00.000Z',
            '2026-09-15T18:00:00.000Z'
        ]);
    });

    test('missing start date never fires', () => {
        assert.equal(nextFireAfter(ev({ type: 'interval' }), { timezone: 'UTC' }, at('2026-09-15T08:00Z')), null);
    });

    test('legacy ISO start dates use their UTC day', () => {
        const legacy = { timezone: 'UTC', startDate: '2026-09-01T18:30:00.000Z' };
        assert.equal(
            iso(nextFireAfter(ev({ type: 'interval', intervalHours: 24 }), legacy, at('2026-09-15T08:00Z'))),
            '2026-09-15T12:00:00.000Z'
        );
    });
});

describe('nextFireAfter — once', () => {
    test('future date with lead', () => {
        assert.equal(
            iso(
                nextFireAfter(
                    ev({ type: 'once', date: '2026-09-20', time: '13:00', lead: 30 }),
                    UTC,
                    at('2026-09-15T08:00Z')
                )
            ),
            '2026-09-20T12:30:00.000Z'
        );
    });

    test('past date never fires', () => {
        assert.equal(nextFireAfter(ev({ type: 'once', date: '2026-09-01' }), UTC, at('2026-09-15T08:00Z')), null);
    });

    test('missing or malformed date never fires', () => {
        for (const date of [null, '', '20-09-2026', '2026/09/20']) {
            assert.equal(nextFireAfter(ev({ type: 'once', date }), UTC, at('2026-09-15T08:00Z')), null, `date=${date}`);
        }
    });

    test('leap day', () => {
        assert.equal(
            iso(nextFireAfter(ev({ type: 'once', date: '2028-02-29' }), UTC, at('2028-02-28T00:00Z'))),
            '2028-02-29T12:00:00.000Z'
        );
    });
});

describe('firesInRange', () => {
    test('includes a fire exactly at `from` and excludes one exactly at `to`', () => {
        const fires = firesInRange(ev({ time: '12:00' }), UTC, at('2026-09-15T12:00Z'), at('2026-09-17T12:00Z'));
        assert.deepEqual(fires.map(iso), ['2026-09-15T12:00:00.000Z', '2026-09-16T12:00:00.000Z']);
    });

    test('empty for disabled events', () => {
        assert.deepEqual(
            firesInRange(ev({ enabled: false }), UTC, at('2026-09-15T00:00Z'), at('2026-09-20T00:00Z')),
            []
        );
    });
});

// ─── Phase 3: the shapes the in-game calendar needs ────────────────────────

// 2026-09-07 is a Monday, and the server declares it week 1. Mondays then fall
// in weeks 1, 2, 3, 4, 1 … on the 7th, 14th, 21st, 28th and 5 October.
const CYCLE = { startDate: '2026-09-01', cycleAnchorDate: '2026-09-07' };
const MONDAY = 1;

describe('cycle events', () => {
    const swordland = props => ev({ type: 'cycle', days: [MONDAY], cycleWeeks: [1, 3], time: '12:00', ...props });

    test('fires in its rotation weeks and skips the others', () => {
        const fires = firesInRange(swordland(), CYCLE, at('2026-09-07T00:00Z'), at('2026-10-06T00:00Z')).map(iso);

        assert.deepEqual(fires, [
            '2026-09-07T12:00:00.000Z', // week 1
            '2026-09-21T12:00:00.000Z', // week 3
            '2026-10-05T12:00:00.000Z' // week 1 again
        ]);
    });

    test('a week-2/4 event interleaves with a week-1/3 one', () => {
        const vikings = swordland({ cycleWeeks: [2, 4] });
        const fires = firesInRange(vikings, CYCLE, at('2026-09-07T00:00Z'), at('2026-10-06T00:00Z')).map(iso);

        assert.deepEqual(fires, ['2026-09-14T12:00:00.000Z', '2026-09-28T12:00:00.000Z']);
    });

    test('the rotation keeps counting across a year boundary', () => {
        // 4 Jan 2027 is a Monday in week 2, so a week-2 event fires then.
        const fires = firesInRange(
            swordland({ cycleWeeks: [2] }),
            CYCLE,
            at('2027-01-01T00:00Z'),
            at('2027-01-08T00:00Z')
        ).map(iso);

        assert.deepEqual(fires, ['2027-01-04T12:00:00.000Z']);
    });

    test('without a cycle anchor the server cannot place it, so it never fires', () => {
        assert.equal(nextFireAfter(swordland(), { startDate: '2026-09-01' }, at('2026-09-07T00:00Z')), null);
    });

    test('needs both weekdays and weeks', () => {
        assert.equal(nextFireAfter(swordland({ days: [] }), CYCLE, at('2026-09-07T00:00Z')), null);
        assert.equal(nextFireAfter(swordland({ cycleWeeks: [] }), CYCLE, at('2026-09-07T00:00Z')), null);
    });

    test('a lead still applies', () => {
        assert.equal(
            iso(nextFireAfter(swordland({ lead: 30 }), CYCLE, at('2026-09-07T00:00Z'))),
            '2026-09-07T11:30:00.000Z'
        );
    });
});

describe('repeat_days', () => {
    test('a weekly event repeats on the following days', () => {
        const fires = firesInRange(
            ev({ type: 'weekly', days: [MONDAY], repeatDays: 3, time: '12:00' }),
            CYCLE,
            at('2026-09-07T00:00Z'),
            at('2026-09-14T00:00Z')
        ).map(iso);

        assert.deepEqual(fires, [
            '2026-09-07T12:00:00.000Z', // Monday
            '2026-09-08T12:00:00.000Z', // Tuesday
            '2026-09-09T12:00:00.000Z' // Wednesday — and nothing on Thursday
        ]);
    });

    test('one row covers a five-day leader phase', () => {
        const fires = firesInRange(
            ev({ type: 'weekly', days: [3], repeatDays: 5, time: '09:00' }), // Wednesday
            CYCLE,
            at('2026-09-07T00:00Z'),
            at('2026-09-14T00:00Z')
        ).map(iso);

        assert.equal(fires.length, 5);
        assert.equal(fires[0], '2026-09-09T09:00:00.000Z');
        assert.equal(fires[4], '2026-09-13T09:00:00.000Z');
    });

    test('repeats apply to cycle events too', () => {
        const fires = firesInRange(
            ev({ type: 'cycle', days: [MONDAY], cycleWeeks: [1], repeatDays: 2, time: '12:00' }),
            CYCLE,
            at('2026-09-07T00:00Z'),
            at('2026-09-20T00:00Z')
        ).map(iso);

        assert.deepEqual(fires, ['2026-09-07T12:00:00.000Z', '2026-09-08T12:00:00.000Z']);
    });

    // The reason repeat_days exists rather than just listing more weekdays: the
    // run belongs to the week its BASE day fell in, so it carries on past the
    // rotation boundary. Listing [6, 0, 1] would drop the Monday, because that
    // Monday is itself in week 2.
    test('a repeat carries on into the next rotation week', () => {
        const SATURDAY = 6;
        const fires = firesInRange(
            ev({ type: 'cycle', days: [SATURDAY], cycleWeeks: [1], repeatDays: 3, time: '12:00' }),
            CYCLE,
            at('2026-09-07T00:00Z'),
            at('2026-09-20T00:00Z')
        ).map(iso);

        assert.deepEqual(fires, [
            '2026-09-12T12:00:00.000Z', // Sat, week 1 — the base day
            '2026-09-13T12:00:00.000Z', // Sun, week 1
            '2026-09-14T12:00:00.000Z' // Mon, already week 2
        ]);
    });

    test('an interval event repeats after each occurrence', () => {
        const fires = firesInRange(
            ev({ type: 'interval', intervalHours: 48, repeatDays: 2, time: '12:00' }),
            { startDate: '2026-09-01' },
            at('2026-09-01T00:00Z'),
            at('2026-09-06T00:00Z')
        ).map(iso);

        assert.deepEqual(fires, [
            '2026-09-01T12:00:00.000Z', // occurrence
            '2026-09-02T12:00:00.000Z', // its repeat day
            '2026-09-03T12:00:00.000Z', // next occurrence
            '2026-09-04T12:00:00.000Z',
            '2026-09-05T12:00:00.000Z'
        ]);
    });

    test('repeat_days of 1 or absent behaves as before', () => {
        const once = firesInRange(
            ev({ type: 'weekly', days: [MONDAY], time: '12:00' }),
            CYCLE,
            at('2026-09-07T00:00Z'),
            at('2026-09-14T00:00Z')
        );
        const explicit = firesInRange(
            ev({ type: 'weekly', days: [MONDAY], repeatDays: 1, time: '12:00' }),
            CYCLE,
            at('2026-09-07T00:00Z'),
            at('2026-09-14T00:00Z')
        );
        assert.deepEqual(once.map(iso), explicit.map(iso));
        assert.equal(once.length, 1);
    });
});

describe('per-event interval anchor', () => {
    const bear = props => ev({ type: 'interval', intervalHours: 48, time: '12:00', ...props });

    test('an event anchor overrides the guild start date', () => {
        // The guild starts 1 Sep (odd days); this event starts 2 Sep (even days).
        assert.equal(
            iso(
                nextFireAfter(bear({ anchorDate: '2026-09-02' }), { startDate: '2026-09-01' }, at('2026-09-01T13:00Z'))
            ),
            '2026-09-02T12:00:00.000Z'
        );
    });

    test('without one it falls back to the guild start date, as every existing event does', () => {
        assert.equal(
            iso(nextFireAfter(bear(), { startDate: '2026-09-01' }, at('2026-09-01T13:00Z'))),
            '2026-09-03T12:00:00.000Z'
        );
    });

    test('two events in one guild can run on different days', () => {
        const config = { startDate: '2026-09-01' };
        const odd = firesInRange(bear(), config, at('2026-09-01T00:00Z'), at('2026-09-06T00:00Z')).map(iso);
        const even = firesInRange(
            bear({ anchorDate: '2026-09-02' }),
            config,
            at('2026-09-01T00:00Z'),
            at('2026-09-06T00:00Z')
        ).map(iso);

        assert.deepEqual(odd, ['2026-09-01T12:00:00.000Z', '2026-09-03T12:00:00.000Z', '2026-09-05T12:00:00.000Z']);
        assert.deepEqual(even, ['2026-09-02T12:00:00.000Z', '2026-09-04T12:00:00.000Z']);
    });

    test('an event anchor works when the guild has none at all', () => {
        assert.equal(
            iso(nextFireAfter(bear({ anchorDate: '2026-09-02' }), {}, at('2026-09-01T00:00Z'))),
            '2026-09-02T12:00:00.000Z'
        );
    });
});
