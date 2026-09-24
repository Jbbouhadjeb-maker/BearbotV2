const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildMessage, formatEventLine } = require('../../src/domain/messages');

const base = {
    name: 'Bear Trap',
    emoji: '🐻',
    type: 'daily',
    time: '21:40',
    lead: 10,
    days: [],
    date: null,
    enabled: true
};

describe('buildMessage', () => {
    test('countdown with a lead', () => {
        assert.equal(buildMessage(base), '🐻 **Bear Trap in 10 minutes** ⏰');
    });

    test('NOW with no lead', () => {
        assert.equal(buildMessage({ ...base, lead: 0 }), '🐻 **Bear Trap NOW** ⏰');
    });

    test('custom message replaces the countdown and is trimmed', () => {
        assert.equal(buildMessage({ ...base, message: '  Rally at 🏰  ' }), '🐻 **Bear Trap**\nRally at 🏰');
    });

    test('blank custom message falls back to the default', () => {
        assert.equal(buildMessage({ ...base, message: '   ' }), '🐻 **Bear Trap in 10 minutes** ⏰');
    });
});

describe('formatEventLine', () => {
    test('daily', () => {
        assert.equal(formatEventLine(base), '🐻 **Bear Trap** — daily 21:40 UTC, 10m before');
    });

    test('interval defaults to 48h', () => {
        assert.equal(
            formatEventLine({ ...base, type: 'interval', lead: 0 }),
            '🐻 **Bear Trap** — every 48h @ 21:40 UTC, on time'
        );
    });

    test('weekly lists days, or "no days"', () => {
        assert.equal(
            formatEventLine({ ...base, type: 'weekly', days: [1, 3] }),
            '🐻 **Bear Trap** — Mon/Wed 21:40 UTC, 10m before'
        );
        assert.equal(
            formatEventLine({ ...base, type: 'weekly', days: [] }),
            '🐻 **Bear Trap** — no days 21:40 UTC, 10m before'
        );
    });

    test('once, disabled, with custom message', () => {
        assert.equal(
            formatEventLine({ ...base, type: 'once', date: '2026-09-20', enabled: false, message: 'hi' }),
            '🐻 **Bear Trap** — once 2026-09-20 21:40 UTC, 10m before _(disabled)_ 💬'
        );
    });
});
