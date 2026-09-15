const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { tzOffsetMs, zonedTimeToUtc, dateParts, startDateParts, subtractLead } = require('../../src/lib/time');

describe('subtractLead', () => {
    test('same day', () => {
        assert.deepEqual(subtractLead(12, 0, 10), { hour: 11, minute: 50 });
    });

    test('zero lead is identity', () => {
        assert.deepEqual(subtractLead(17, 29, 0), { hour: 17, minute: 29 });
    });

    test('wraps across midnight', () => {
        assert.deepEqual(subtractLead(0, 5, 10), { hour: 23, minute: 55 });
    });
});

describe('zonedTimeToUtc', () => {
    test('UTC is identity', () => {
        assert.equal(zonedTimeToUtc(2026, 8, 15, 21, 40, 'UTC').toISOString(), '2026-09-15T21:40:00.000Z');
    });

    test('Asia/Jakarta (UTC+7, no DST)', () => {
        assert.equal(zonedTimeToUtc(2026, 8, 15, 20, 0, 'Asia/Jakarta').toISOString(), '2026-09-15T13:00:00.000Z');
    });

    test('America/New_York in summer (UTC-4) and winter (UTC-5)', () => {
        assert.equal(zonedTimeToUtc(2026, 6, 1, 9, 0, 'America/New_York').toISOString(), '2026-07-01T13:00:00.000Z');
        assert.equal(zonedTimeToUtc(2026, 0, 15, 9, 0, 'America/New_York').toISOString(), '2026-01-15T14:00:00.000Z');
    });

    test('day overflow normalises (Sep 31 → Oct 1)', () => {
        assert.equal(zonedTimeToUtc(2026, 8, 31, 0, 0, 'UTC').toISOString(), '2026-10-01T00:00:00.000Z');
    });
});

describe('tzOffsetMs', () => {
    test('Jakarta is +7h', () => {
        assert.equal(tzOffsetMs(new Date('2026-09-15T00:00Z'), 'Asia/Jakarta'), 7 * 3600 * 1000);
    });
});

// dateParts also carries a stray `literal: NaN` key from formatToParts; only the date fields matter.
const ymd = ({ year, month, day }) => ({ year, month, day });

describe('dateParts', () => {
    test('calendar day as seen in a timezone', () => {
        assert.deepEqual(ymd(dateParts('2026-09-15T20:00:00Z', 'Asia/Jakarta')), { year: 2026, month: 9, day: 16 });
        assert.deepEqual(ymd(dateParts('2026-09-15T20:00:00Z', 'UTC')), { year: 2026, month: 9, day: 15 });
    });
});

// KNOWN BUG (plan Phase 3): the one-time "Set Date" modal validates with DATE_REGEX + Date.parse,
// and V8 parses '2026-02-30' as 2026-03-02, so impossible dates are silently accepted.
test('Date.parse rolls impossible dates over instead of rejecting them (known bug)', () => {
    assert.equal(new Date('2026-02-30').toISOString(), '2026-03-02T00:00:00.000Z');
});
test.todo('parseDate rejects impossible dates such as 2026-02-30 (Phase 3)');

describe('startDateParts', () => {
    test('plain date', () => {
        assert.deepEqual(startDateParts('2026-06-28'), { year: 2026, month: 6, day: 28 });
    });

    test('legacy ISO instant uses its UTC day', () => {
        assert.deepEqual(ymd(startDateParts('2026-06-28T23:30:00.000Z')), { year: 2026, month: 6, day: 28 });
    });

    test('empty', () => {
        assert.equal(startDateParts(null), null);
        assert.equal(startDateParts(''), null);
    });
});
