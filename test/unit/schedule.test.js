const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { nextFireAfter, firesInRange } = require('../../src/domain/schedule');

const UTC = { timezone: 'UTC', startDate: '2026-09-01' };
const at = iso => new Date(iso);
const iso = d => (d ? d.toISOString() : d);

function ev(props) {
    return {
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

    test('uses the guild timezone (Asia/Jakarta, UTC+7)', () => {
        const cfg = { timezone: 'Asia/Jakarta' };
        assert.equal(
            iso(nextFireAfter(ev({ time: '20:00' }), cfg, at('2026-09-15T08:00Z'))),
            '2026-09-15T13:00:00.000Z'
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

    // KNOWN BUG (PRD §8 / plan Phase 3): the reminder for a Wednesday 00:05 event with a
    // 10 min lead should fire Tuesday 23:55. Today's rules match the weekday against the
    // *reminder* instant, so it fires Wednesday 23:55 — i.e. before Thursday 00:05, a day late.
    test('lead crossing midnight currently stays on the selected weekday (known bug)', () => {
        const got = nextFireAfter(
            ev({ type: 'weekly', days: [3], time: '00:05', lead: 10 }),
            UTC,
            at('2026-09-15T08:00Z')
        );
        assert.equal(iso(got), '2026-09-16T23:55:00.000Z');
    });

    test.todo('lead crossing midnight fires on the previous day (Phase 3 fix: expect 2026-09-15T23:55Z)');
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
