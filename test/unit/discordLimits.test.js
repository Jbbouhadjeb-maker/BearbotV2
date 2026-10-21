// Discord allows 5 action rows per message and 5 buttons per row. The event
// editor has twice come within one component of that ceiling, and exceeding it
// fails at send time — in the user's face, not in CI. These tests make the
// budget explicit so the next control that gets added fails here instead.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { TYPE_OPTIONS } = require('../../src/config/constants');
const {
    buildCycleWeekPicker,
    buildEventEditor,
    buildGroupEditor,
    buildStartDatePicker
} = require('../../src/discord/ui/eventEditor');
const { expandSeedSet } = require('../../src/domain/catalog');
const { groupEvents } = require('../../src/domain/eventGroups');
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

    // The panel's fullest state, which is the one that overflows: a server with
    // setup outstanding carries the Finish-setup row on top of the three settings
    // rows and the reset — exactly five. There is no room left for a sixth row, so
    // anything new has to join an existing one.
    test('the panel at its fullest is exactly at the row limit', () => {
        const { expandSeedSet } = require('../../src/domain/catalog');
        const rows = rowsOf(buildPanel({ events: expandSeedSet(), channelId: null }));

        assert.equal(rows.length, MAX_ROWS, `a fresh server's panel has ${rows.length} rows`);
        for (const row of rows) {
            assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW, 'a panel row holds more than 5 buttons');
        }
    });

    test('the start-date picker fits', () => {
        const rows = rowsOf(buildStartDatePicker());
        assert.ok(rows.length <= MAX_ROWS);
        for (const row of rows) assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW);
    });

    // The group editor is the one screen that grows with the data: a preset with
    // enough phases would overflow, and the catalog is still being filled in.
    test('every seeded event fits in its group editor', () => {
        for (const group of groupEvents(expandSeedSet())) {
            const rows = rowsOf(buildGroupEditor(group));
            assert.ok(rows.length <= MAX_ROWS, `${group.name} needs ${rows.length} action rows`);
            for (const row of rows) {
                assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW, `${group.name} has a row over 5 buttons`);
            }
        }
    });

    // 4 rows of phase buttons plus the action row is the ceiling: 20 phases.
    test('the group editor overflows only past 20 phases', () => {
        const phases = n => ({
            name: 'Huge',
            emoji: '📌',
            groupId: 'g',
            needsTime: 0,
            enabled: true,
            rows: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Huge — Phase ${i}`, timeConfirmed: true }))
        });
        assert.equal(rowsOf(buildGroupEditor(phases(20))).length, MAX_ROWS);
        assert.ok(rowsOf(buildGroupEditor(phases(21))).length > MAX_ROWS, 'a 21st phase would need a 6th row');
    });

    // Four weeks in one row leaves a single button spare, so a fifth rotation
    // week would not fit — which is fine, the rotation is four weeks long.
    test('the rotation-week picker fits', () => {
        const rows = rowsOf(buildCycleWeekPicker());
        assert.ok(rows.length <= MAX_ROWS);
        for (const row of rows) assert.ok(componentsIn(row).length <= MAX_BUTTONS_PER_ROW);
    });

    // /today had NO field-length test, which is how it came to throw.
    //
    // An embed field holds 1024 characters, and /today's day lists grow with the
    // busiest day a server can have. With officer items mixed into those lists, a
    // leader on a Friday carrying the most Sanctuary battles the catalog allows
    // produced 1066 characters and discord.js rejected the field — so the command
    // broke for the person with the most to do, on the day with the most in it.
    //
    // Parameterised over the battle count so the ceiling is asserted rather than
    // assumed: if the catalog's cap rises, this is what says whether it still fits.
    describe('/today survives the busiest day a server can have', () => {
        const { buildTodayList } = require('../../src/discord/ui/today');
        const { MAX_SANCTUARY_BATTLES } = require('../../src/config/constants');

        // A Sanctuary Friday with `n` battles, every other seeded event timed too.
        //
        // The battle phase is found by what it IS — a member-facing reminder timed
        // from the sanctuary answer — rather than by name, so this keeps working
        // whether the catalog calls it `participation` or `battle_1`.
        const isBattle = e =>
            e.presetKey === 'sanctuary_battle' &&
            e.notify === 'reminder' &&
            e.audience !== 'leaders' &&
            Boolean(e.timeSource);

        function busiestFriday(n) {
            const base = expandSeedSet();
            const template = base.find(isBattle);
            assert.ok(template, 'the fixture must find a Sanctuary battle phase to copy');

            const battles = Array.from({ length: n }, (_, i) => ({
                ...template,
                id: `sim-b${i}`,
                phaseKey: `battle_${i + 1}`,
                name: `Sanctuary & Fortress — Sanctuary battle ${i + 1}`,
                time: `${String(9 + i).padStart(2, '0')}:00`,
                timeSource: `sanctuary_time_${i + 1}`,
                timeConfirmed: true,
                enabled: true
            }));

            const events = [...base.filter(e => !isBattle(e)), ...battles].map(e =>
                e.timeSource && !e.timeConfirmed ? { ...e, time: '08:00', timeConfirmed: true, enabled: true } : e
            );

            return {
                events,
                channelId: 'c',
                leaderChannelId: 'officers',
                cycleAnchorDate: '2026-09-07',
                startDate: '2026-09-01',
                defaultLead: 10
            };
        }

        const FRIDAY = new Date('2026-09-11T00:30:00.000Z'); // before everything, so nothing is filtered out

        for (const n of [1, 3, 5, MAX_SANCTUARY_BATTLES]) {
            for (const isLeader of [false, true]) {
                test(`${n} battle(s), ${isLeader ? 'leader' : 'member'}`, () => {
                    const embed = buildTodayList(busiestFriday(n), FRIDAY, { isLeader }).embeds[0].toJSON();

                    for (const field of embed.fields) {
                        assert.ok(
                            field.value.length <= 1024,
                            `field "${field.name}" is ${field.value.length} chars, limit 1024`
                        );
                    }
                    assert.ok(embed.fields.length <= 25, `${embed.fields.length} fields, limit 25`);
                    assert.ok(JSON.stringify(embed).length <= 6000, 'embed exceeds 6000 characters');
                });
            }
        }
    });

    // An OPTIONAL setting has to be reversible, and `min_values` is what decides it.
    //
    // Discord defaults a select to `min_values: 1`, so leaving it off makes exactly
    // one choice mandatory — an empty selection cannot even be submitted. That is
    // how the mention role became one-way: the panel promised "defaults to
    // @everyone" and would not let anyone back to it.
    //
    // Asserted on the rendered JSON rather than the builder, because the default is
    // applied by Discord and not by us: the absence of the field IS the bug, and
    // only the serialised form shows it.
    describe('a setting is clearable exactly when it is optional', () => {
        const {
            buildChannelPicker,
            buildRolePicker,
            buildLeaderChannelPicker,
            buildLeaderRolePicker
        } = require('../../src/discord/ui/eventEditor');
        const { buildStep } = require('../../src/discord/ui/setup');

        const menuOf = payload => payload.components[0].toJSON().components[0];

        for (const [what, build] of [
            ['the mention role', buildRolePicker],
            ['the officer channel', buildLeaderChannelPicker],
            ['the leaders role', buildLeaderRolePicker]
        ]) {
            test(`${what} can be cleared`, () => {
                assert.equal(menuOf(build()).min_values, 0, `${what} is optional, so it must be unsettable`);
            });
        }

        // The other side of the rule, and it matters as much: with no reminder
        // channel nothing is sent at all, which is why the panel and the guided
        // setup both treat it as the first thing that breaks.
        test('the reminder channel cannot', () => {
            assert.equal(menuOf(buildChannelPicker()).min_values, undefined, 'required, so Discord’s default of 1');
        });

        test('nor the one in the guided setup', () => {
            const step = buildStep({ events: expandSeedSet() });
            assert.equal(menuOf(step).custom_id, 'stp_channel');
            assert.equal(menuOf(step).min_values, undefined);
        });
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
