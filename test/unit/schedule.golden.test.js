// Characterization ("golden") tests: freeze what the current scheduling rules produce
// for a realistic config at fixed instants. Later refactors (UTC-only, the new
// scheduler) must reproduce this output except for deliberate, separately-tested fixes.
//
// Regenerate after an intentional change with: UPDATE_GOLDEN=1 npm run test:unit
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { firesInRange } = require('../../src/domain/schedule');
const config = require('../fixtures/legacy-config.json');

const GOLDEN_FILE = path.join(__dirname, '..', 'fixtures', 'schedule-golden.json');
const WINDOW_MS = 72 * 60 * 60 * 1000;
const INSTANTS = [
    '2026-09-15T08:00:00.000Z',
    '2026-09-16T11:50:00.000Z', // exactly on Bear 1's reminder (range start is inclusive)
    '2026-12-31T23:59:00.000Z', // year boundary
    '2028-02-28T12:00:00.000Z' // leap day ahead
];

function snapshot() {
    const out = {};
    for (const at of INSTANTS) {
        const from = new Date(at);
        const to = new Date(from.getTime() + WINDOW_MS);
        out[at] = {};
        for (const [guildId, guild] of Object.entries(config)) {
            for (const ev of guild.events) {
                out[at][`${guildId}/${ev.id}`] = firesInRange(ev, guild, from, to).map(d => d.toISOString());
            }
        }
    }
    return out;
}

test('scheduling output matches the golden snapshot', () => {
    const actual = snapshot();
    if (process.env.UPDATE_GOLDEN) {
        fs.writeFileSync(GOLDEN_FILE, JSON.stringify(actual, null, 2) + '\n');
    }
    const expected = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
    assert.deepEqual(actual, expected);
});
