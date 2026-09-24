const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildPanel } = require('../../src/discord/ui/panel');

const fieldNamed = (panel, name) => panel.embeds[0].toJSON().fields.find(f => f.name.includes(name))?.value;

const base = { events: [], channelId: 'c', mentionRole: null };

describe('config panel', () => {
    describe('the rotation field', () => {
        // Tuesday 15 September 2026; the week began Monday the 14th.
        const now = new Date('2026-09-15T09:00:00Z');

        test('says which week it is, not just when week 1 was', () => {
            const value = fieldNamed(buildPanel({ ...base, cycleAnchorDate: '2026-09-14' }, now), 'Rotation');

            assert.match(value, /Week 1 this week/);
            assert.match(value, /week 1: 2026-09-14/);
        });

        // The point of showing the week: an anchor set weeks ago is otherwise
        // arithmetic the admin has to do themselves to notice it drifted.
        test('counts forward through the four-week rotation', () => {
            for (const [anchor, week] of [
                ['2026-09-14', 1],
                ['2026-09-07', 2],
                ['2026-08-31', 3],
                ['2026-08-24', 4],
                ['2026-08-17', 1] // wraps
            ]) {
                const value = fieldNamed(buildPanel({ ...base, cycleAnchorDate: anchor }, now), 'Rotation');
                assert.match(value, new RegExp(`Week ${week} this week`), anchor);
            }
        });

        test('reads "Not set" with no anchor, so cycle events explain themselves', () => {
            assert.equal(fieldNamed(buildPanel(base, now), 'Rotation'), 'Not set');
        });
    });

    test('the rotation button no longer claims to mean week 1', () => {
        const labels = buildPanel(base).components.flatMap(row =>
            row.toJSON().components.map(c => [c.custom_id, c.label])
        );
        assert.deepEqual(
            labels.find(([id]) => id === 'set_cycle'),
            ['set_cycle', 'Rotation Week']
        );
    });
});
