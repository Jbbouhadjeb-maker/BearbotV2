// Discord allows 5 action rows per message and 5 buttons per row. The event
// editor has twice come within one component of that ceiling, and exceeding it
// fails at send time — in the user's face, not in CI. These tests make the
// budget explicit so the next control that gets added fails here instead.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { TYPE_OPTIONS } = require('../../src/config/constants');
const { buildCycleWeekPicker, buildEventEditor, buildStartDatePicker } = require('../../src/discord/ui/eventEditor');
const { buildHelp } = require('../../src/discord/ui/help');
const { buildPanel } = require('../../src/discord/ui/panel');
const { commandDefinitions } = require('../../src/discord/commands/definitions');
const { createRoutes } = require('../../src/discord/routes');

const MAX_ROWS = 5;
const MAX_BUTTONS_PER_ROW = 5;
const MAX_SELECT_OPTIONS = 25;

const event = props => ({
    id: 'e1',
    name: 'Event',
    emoji: '🐻',
    type: 'daily',
    time: '12:00',
    lead: 10,
    intervalHours: 48,
    days: [1, 4],
    cycleWeeks: [1, 3],
    date: '2026-10-01',
    enabled: true,
    ...props
});

const rowsOf = payload => payload.components ?? [];
const componentsIn = row => row.components ?? [];

describe('Discord component limits', () => {
    for (const { value: type } of TYPE_OPTIONS) {
        test(`the ${type} editor fits in one message`, () => {
            const rows = rowsOf(buildEventEditor(event({ type })));

            assert.ok(rows.length <= MAX_ROWS, `${type}: ${rows.length} action rows, limit ${MAX_ROWS}`);
            for (const row of rows) {
                const count = componentsIn(row).length;
                assert.ok(count <= MAX_BUTTONS_PER_ROW, `${type}: a row holds ${count} components, limit 5`);
            }
        });

        test(`the ${type} editor leaves every select inside its option limit`, () => {
            for (const row of rowsOf(buildEventEditor(event({ type })))) {
                for (const component of componentsIn(row)) {
                    const options = component.data?.options;
                    if (!options) continue;
                    assert.ok(
                        options.length <= MAX_SELECT_OPTIONS,
                        `${type}: a select offers ${options.length} options, limit ${MAX_SELECT_OPTIONS}`
                    );
                }
            }
        });
    }

    test('the config panel fits too', () => {
        const rows = rowsOf(buildPanel({ events: [], channelId: 'c', mentionRole: null }));
        assert.ok(rows.length <= MAX_ROWS, `panel has ${rows.length} action rows`);
        for (const row of rows) {
            assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW, 'a panel row holds more than 5 buttons');
        }
    });

    test('the start-date picker fits', () => {
        const rows = rowsOf(buildStartDatePicker());
        assert.ok(rows.length <= MAX_ROWS);
        for (const row of rows) assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW);
    });

    // Four weeks in one row leaves a single button spare, so a fifth rotation
    // week would not fit — which is fine, the rotation is four weeks long.
    test('the rotation-week picker fits', () => {
        const rows = rowsOf(buildCycleWeekPicker());
        assert.ok(rows.length <= MAX_ROWS);
        for (const row of rows) assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW);
    });

    // Embeds have their own ceilings, and /help grows with every command added.
    test('the help embed stays inside the embed limits', () => {
        const embed = buildHelp(commandDefinitions, createRoutes({})).data;
        assert.ok(embed.fields.length <= 25, `${embed.fields.length} fields, limit 25`);
        for (const field of embed.fields) {
            assert.ok(field.value.length <= 1024, `field "${field.name}" is ${field.value.length} chars, limit 1024`);
        }
        assert.ok(JSON.stringify(embed).length <= 6000, 'embed exceeds 6000 characters');
    });
});
