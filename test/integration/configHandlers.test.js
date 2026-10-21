const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');

const { MAX_EVENTS } = require('../../src/config/constants');
const { expandSeedSet } = require('../../src/domain/catalog');
const { countGroups } = require('../../src/domain/eventGroups');
const { rotationWeek } = require('../../src/domain/schedule');
const { startDateParts } = require('../../src/lib/time');
const { createHarness } = require('../helpers/routeHarness');
const { onlyCall, toJSON } = require('../helpers/fakeInteraction');

const GID = 'guild-1';

function event(props = {}) {
    // Mirrors the repository: a chosen lead is stored as the per-event override.
    const lead = props.leadOverride ?? props.lead ?? 10;
    return {
        leadOverride: lead,
        id: 'ev-1',
        name: 'Bear Trap',
        emoji: '🐻',
        type: 'daily',
        time: '12:00',
        lead: 10,
        intervalHours: 48,
        days: [],
        date: null,
        message: null,
        enabled: true,
        ...props
    };
}

function guild(events = [event()], props = {}) {
    return {
        [GID]: { startDate: '2026-09-01', channelId: 'channel-1', mentionRole: null, timezone: 'UTC', events, ...props }
    };
}

const admin = spec => ({ admin: true, guildId: GID, ...spec });
const saved = h => h.ctx.guildConfigs.dump()[GID];
const customIds = payload => toJSON(payload.components).flatMap(row => row.components.map(c => c.custom_id));

// Asserts the change was persisted, rescheduled and pushed to the live panel.
//
// Found by name rather than taken from the end of the list: every config change
// also asks the scheduler to post any form it owes, so `schedule` is no longer the
// last call it receives.
function assertPersisted(h) {
    const scheduled = h.ctx.scheduler.calls.filter(c => c.method === 'schedule').at(-1);

    assert.ok(scheduled, 'the change was rescheduled');
    assert.equal(scheduled.guildId, GID);
    assert.equal(h.ctx.panels.calls.at(-1).method, 'refresh');
    assert.deepEqual(scheduled.config, saved(h));
}

describe('/config panel', () => {
    test('replies with the panel and remembers the message for refreshes', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'command', name: 'config' }));

        const { method, payload } = onlyCall(i);
        assert.equal(method, 'reply');
        const embed = toJSON(payload.embeds[0]);
        assert.equal(embed.title, '⚙️ Bot Configuration Panel');
        assert.match(embed.description, /Events \(1\/25\)/);
        assert.match(embed.description, /Bear Trap/);
        assert.deepEqual(customIds(payload), [
            'evt_add',
            'evt_edit',
            'evt_remove',
            'evt_seed',
            'set_channel',
            'set_role',
            'set_start',
            'set_cycle',
            'set_digest',
            'set_lead',
            'set_leader_channel',
            'set_leader_role',
            // Last, and on a row of its own: destructive, so it must not sit
            // beside a setting anyone presses casually.
            'cfg_reset'
        ]);
        assert.deepEqual(h.ctx.panels.calls, [{ method: 'set', guildId: GID, message: await i.fetchReply() }]);
    });

    test('works for a guild with no saved config yet', async () => {
        const h = createHarness();
        const i = await h.send(admin({ kind: 'command', name: 'config' }));
        assert.match(toJSON(onlyCall(i).payload.embeds[0]).description, /No events yet/);
    });
});

describe('add event', () => {
    test('Add Event opens the name/time modal', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'evt_add' }));
        const { method, payload } = onlyCall(i);
        assert.equal(method, 'showModal');
        const modal = toJSON(payload);
        assert.equal(modal.custom_id, 'evt_addmodal');
        assert.deepEqual(
            modal.components.map(r => r.components[0].custom_id),
            ['name', 'time', 'message']
        );
    });

    test('Add Event refuses past the event limit', async () => {
        const events = Array.from({ length: MAX_EVENTS }, (_, n) => event({ id: `ev-${n}` }));
        const h = createHarness({ guilds: guild(events) });
        const i = await h.send(admin({ kind: 'button', customId: 'evt_add' }));
        assert.equal(onlyCall(i).payload.content, `❌ Limit reached (${MAX_EVENTS} events).`);
    });

    test('submitting the modal saves the event and opens the editor', async () => {
        const h = createHarness({ guilds: guild([]) });
        const i = await h.send(
            admin({
                kind: 'modal',
                customId: 'evt_addmodal',
                fields: { name: ' Arena ', time: '9:30', message: ' Go! ' }
            })
        );

        const events = saved(h).events;
        assert.equal(events.length, 1);
        assert.deepEqual(
            { name: events[0].name, time: events[0].time, message: events[0].message, type: events[0].type },
            { name: 'Arena', time: '9:30', message: 'Go!', type: 'daily' }
        );
        assertPersisted(h);

        const { method, payload } = onlyCall(i);
        assert.equal(method, 'reply');
        assert.equal(payload.flags, MessageFlags.Ephemeral);
        assert.match(payload.content, /Editing \*\*📌 Arena\*\*/);
        assert.ok(customIds(payload).includes(`evt:${events[0].id}:type`));
    });

    test('blank name and message fall back to defaults', async () => {
        const h = createHarness({ guilds: guild([]) });
        await h.send(
            admin({ kind: 'modal', customId: 'evt_addmodal', fields: { name: '', time: '12:00', message: '   ' } })
        );
        assert.equal(saved(h).events[0].name, 'New Event');
        assert.equal(saved(h).events[0].message, null);
    });

    test('invalid time is rejected without saving', async () => {
        const h = createHarness({ guilds: guild([]) });
        const i = await h.send(
            admin({ kind: 'modal', customId: 'evt_addmodal', fields: { name: 'X', time: '25:00', message: '' } })
        );
        assert.match(onlyCall(i).payload.content, /Invalid time `25:00`/);
        assert.equal(saved(h).events.length, 0);
        assert.equal(h.ctx.scheduler.calls.length, 0);
    });
});

describe('edit / remove chooser', () => {
    for (const [customId, selectId] of [
        ['evt_edit', 'evt_edit_select'],
        ['evt_remove', 'evt_remove_select']
    ]) {
        test(`${customId} lists events in a select`, async () => {
            const h = createHarness({ guilds: guild([event(), event({ id: 'ev-2', name: 'Arena', emoji: '⚔️' })]) });
            const i = await h.send(admin({ kind: 'button', customId }));
            const select = toJSON(onlyCall(i).payload.components)[0].components[0];
            assert.equal(select.custom_id, selectId);
            assert.deepEqual(
                select.options.map(o => [o.value, o.label, o.description]),
                [
                    // "e:" marks a hand-built event; a catalog event is "g:<group>".
                    ['e:ev-1', 'Bear Trap', '🐻 Bear Trap — daily 12:00 UTC, 10m before'],
                    ['e:ev-2', 'Arena', '⚔️ Arena — daily 12:00 UTC, 10m before']
                ]
            );
        });

        test(`${customId} with no events explains what to do`, async () => {
            const h = createHarness({ guilds: guild([]) });
            const i = await h.send(admin({ kind: 'button', customId }));
            assert.equal(onlyCall(i).payload.content, 'No events yet. Use **➕ Add Event** first.');
        });
    }

    test('choosing an event to edit shows its editor', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'stringSelect', customId: 'evt_edit_select', values: ['ev-1'] }));
        const { method, payload } = onlyCall(i);
        assert.equal(method, 'update');
        assert.match(payload.content, /Editing \*\*🐻 Bear Trap\*\*/);
    });

    test('choosing an event to remove deletes it', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'stringSelect', customId: 'evt_remove_select', values: ['ev-1'] }));
        assert.deepEqual(onlyCall(i).payload, { content: '🗑️ Removed **Bear Trap**.', components: [] });
        assert.deepEqual(saved(h).events, []);
        assertPersisted(h);
    });

    for (const customId of ['evt_edit_select', 'evt_remove_select']) {
        test(`${customId} for a deleted event says it no longer exists`, async () => {
            const h = createHarness({ guilds: guild() });
            const i = await h.send(admin({ kind: 'stringSelect', customId, values: ['gone'] }));
            assert.equal(onlyCall(i).payload.content, '⚠️ That event no longer exists.');
        });
    }
});

describe('event editor buttons', () => {
    test('toggle disables then re-enables', async () => {
        const h = createHarness({ guilds: guild() });
        const first = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:toggle' }));
        assert.equal(saved(h).events[0].enabled, false);
        assertPersisted(h);
        const labels = toJSON(onlyCall(first).payload.components)
            .flatMap(r => r.components)
            .map(c => c.label);
        assert.ok(labels.includes('Enable'));

        await h.send(admin({ kind: 'button', customId: 'evt:ev-1:toggle' }));
        assert.equal(saved(h).events[0].enabled, true);
    });

    test('delete removes the event', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:delete' }));
        assert.deepEqual(onlyCall(i).payload, { content: '🗑️ Deleted **Bear Trap**.', components: [] });
        assert.deepEqual(saved(h).events, []);
    });

    test('done closes the editor without saving', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:done' }));
        assert.deepEqual(onlyCall(i).payload, { content: '✅ Saved **🐻 Bear Trap**.', components: [] });
        assert.equal(h.ctx.scheduler.calls.length, 0);
    });

    test('Name / Time opens a pre-filled modal', async () => {
        const h = createHarness({ guilds: guild([event({ message: 'Rally' })]) });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:nametime' }));
        const modal = toJSON(onlyCall(i).payload);
        assert.equal(modal.custom_id, 'evt:ev-1:nametime');
        assert.deepEqual(
            modal.components.map(r => r.components[0].value),
            ['Bear Trap', '12:00', 'Rally']
        );
    });

    test('Set Date opens a pre-filled date modal', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'once', date: '2026-10-01' })]) });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:setdate' }));
        const modal = toJSON(onlyCall(i).payload);
        assert.equal(modal.custom_id, 'evt:ev-1:setdate');
        assert.equal(modal.components[0].components[0].value, '2026-10-01');
    });

    test('Weeks opens a pre-filled rotation modal for a cycle event', async () => {
        const h = createHarness({
            guilds: guild([event({ type: 'cycle', days: [1], cycleWeeks: [1, 3], repeatDays: 2 })])
        });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:weeks' }));
        const modal = toJSON(onlyCall(i).payload);

        assert.equal(modal.custom_id, 'evt:ev-1:weeks');
        assert.deepEqual(
            modal.components.map(r => r.components[0].value),
            ['1,3', '2']
        );
    });

    test('Start Day opens the per-event anchor modal', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'interval', anchorDate: '2026-10-01' })]) });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:ev-1:anchor' }));
        const modal = toJSON(onlyCall(i).payload);

        assert.equal(modal.custom_id, 'evt:ev-1:anchor');
        assert.equal(modal.components[0].components[0].value, '2026-10-01');
    });

    test('buttons for a deleted event say it no longer exists', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'evt:gone:toggle' }));
        assert.deepEqual(onlyCall(i).payload, { content: '⚠️ That event no longer exists.', components: [] });
    });
});

describe('cycle weeks and per-event anchor', () => {
    const cycleGuild = () => guild([event({ type: 'cycle', days: [1] })]);

    test('weeks and a repeat are stored', async () => {
        const h = createHarness({ guilds: cycleGuild() });
        await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:weeks', fields: { weeks: ' 3, 1 ', repeat: '3' } }));

        const ev = saved(h).events[0];
        assert.deepEqual(ev.cycleWeeks, [1, 3], 'sorted and de-duplicated');
        assert.equal(ev.repeatDays, 3);
    });

    test('a repeat of 1 is stored as none, so the row stays simple', async () => {
        const h = createHarness({ guilds: cycleGuild() });
        await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:weeks', fields: { weeks: '2', repeat: '1' } }));
        assert.equal(saved(h).events[0].repeatDays, null);
    });

    for (const weeks of ['', '0', '5', 'two', '1,9']) {
        test(`weeks "${weeks}" is rejected`, async () => {
            const h = createHarness({ guilds: cycleGuild() });
            const i = await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:weeks', fields: { weeks, repeat: '' } }));
            assert.match(onlyCall(i).payload.content, /Weeks must be numbers from 1 to 4/);
            assert.equal(saved(h).events[0].cycleWeeks, undefined, 'nothing is stored');
        });
    }

    test('a repeat beyond a week is rejected', async () => {
        const h = createHarness({ guilds: cycleGuild() });
        const i = await h.send(
            admin({ kind: 'modal', customId: 'evt:ev-1:weeks', fields: { weeks: '1', repeat: '9' } })
        );
        assert.match(onlyCall(i).payload.content, /Repeat must be a whole number of days from 1 to 7/);
    });

    test('an anchor date is stored, and blank clears it', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'interval' })]) });

        await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:anchor', fields: { anchor: '2026-10-01' } }));
        assert.equal(saved(h).events[0].anchorDate, '2026-10-01');

        await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:anchor', fields: { anchor: '  ' } }));
        assert.equal(saved(h).events[0].anchorDate, null, 'blank falls back to the server default');
    });

    test('an invalid anchor date is rejected', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'interval' })]) });
        const i = await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:anchor', fields: { anchor: '01-10-2026' } }));
        assert.match(onlyCall(i).payload.content, /Invalid date/);
    });
});

// The harness clock sits on Tuesday 15 September 2026, so the current rotation
// week starts on Monday the 14th.
describe('rotation anchor', () => {
    test('the button offers all four weeks, and names the week it is asking about', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'set_cycle' }));

        const { payload } = onlyCall(i);
        // "This week" alone is what people misread, on exactly the day they set
        // this up. The harness clock is Tuesday 15 September 2026.
        assert.match(payload.content, /Monday to Sunday/);
        assert.match(payload.content, /this week is \*\*Mon 14 – Sun 20 Sep\*\*/);
        assert.deepEqual(customIds(payload), ['cycle_week_1', 'cycle_week_2', 'cycle_week_3', 'cycle_week_4']);
        assert.ok(!saved(h).cycleAnchorDate, 'opening the picker is not yet choosing');
    });

    test('week 1 stores the Monday of the current week', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'cycle_week_1' }));

        assert.equal(saved(h).cycleAnchorDate, '2026-09-14');
        assert.match(onlyCall(i).payload.content, /Mon 14 – Sun 20 Sep is week 1/);
        assert.match(onlyCall(i).payload.content, /Week 2 begins \*\*Monday 21 September\*\*/);
    });

    // The case that was unreachable before: joining mid-rotation.
    test('week 3 back-dates the anchor by two weeks', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'cycle_week_3' }));

        assert.equal(saved(h).cycleAnchorDate, '2026-08-31');
        assert.match(onlyCall(i).payload.content, /Mon 14 – Sun 20 Sep is week 3/);
        assert.match(onlyCall(i).payload.content, /Week 4 begins \*\*Monday 21 September\*\*/);
    });

    // Reported from a live server. Setting up on Sunday 27 September 2026, with a
    // new rotation week starting the next day, pressing "Week 3" made Monday the
    // 28th week FOUR — because "this week" meant the week ending that Sunday
    // while the admin meant the one starting tomorrow. The arithmetic was right;
    // the question did not say which seven days it meant.
    describe('setting it on a Sunday', () => {
        const SUNDAY = new Date('2026-09-27T18:00:00.000Z');
        const mondayAfter = Date.UTC(2026, 8, 28);

        const weekOfMondayAfter = h => rotationWeek(mondayAfter, startDateParts(saved(h).cycleAnchorDate));

        test('the question names the week that is ending, not the one starting', async () => {
            const h = createHarness({ guilds: guild(), now: SUNDAY });
            const i = await h.send(admin({ kind: 'button', customId: 'set_cycle' }));

            assert.match(onlyCall(i).payload.content, /this week is \*\*Mon 21 – Sun 27 Sep\*\*/);
        });

        test('answering for that week puts the next Monday where it belongs', async () => {
            const h = createHarness({ guilds: guild(), now: SUNDAY });
            const i = await h.send(admin({ kind: 'button', customId: 'cycle_week_2' }));

            assert.equal(weekOfMondayAfter(h), 3, 'Monday the 28th starts week 3');
            assert.match(onlyCall(i).payload.content, /Week 3 begins \*\*Monday 28 September\*\*/);
        });

        // The old behaviour, which is now what the question actually asks for.
        test('answering Week 3 means the week ending today was week 3', async () => {
            const h = createHarness({ guilds: guild(), now: SUNDAY });
            const i = await h.send(admin({ kind: 'button', customId: 'cycle_week_3' }));

            assert.equal(weekOfMondayAfter(h), 4);
            assert.match(onlyCall(i).payload.content, /Mon 21 – Sun 27 Sep is week 3/);
            assert.match(onlyCall(i).payload.content, /Week 4 begins/, 'so the mistake is visible at once');
        });

        test('the panel keeps the boundary on screen afterwards', async () => {
            const h = createHarness({ guilds: guild(), now: SUNDAY });
            await h.send(admin({ kind: 'button', customId: 'cycle_week_2' }));

            const i = await h.send(admin({ kind: 'command', name: 'config' }));
            const field = toJSON(onlyCall(i).payload.embeds[0]).fields.find(f => f.name.includes('Rotation'));
            assert.match(field.value, /Week 2\*\* this week \(Mon 21 – Sun 27 Sep\)/);
            assert.match(field.value, /week 3 from Monday 28 September/);
        });
    });

    test('every week round-trips to the week it claims', async () => {
        for (const [week, expected] of [
            [1, '2026-09-14'],
            [2, '2026-09-07'],
            [3, '2026-08-31'],
            [4, '2026-08-24']
        ]) {
            const h = createHarness({ guilds: guild() });
            await h.send(admin({ kind: 'button', customId: `cycle_week_${week}` }));

            const anchor = saved(h).cycleAnchorDate;
            assert.equal(anchor, expected, `week ${week}`);
            // The anchor is only right if reading it back yields the same week.
            assert.equal(rotationWeek(Date.UTC(2026, 8, 15), startDateParts(anchor)), week, `week ${week} round-trip`);
        }
    });
});

describe('event editor selects', () => {
    const cases = [
        ['type', ['weekly'], ev => ev.type, 'weekly'],
        ['emoji', ['⚔️'], ev => ev.emoji, '⚔️'],
        // Picking a lead sets the per-event override, which is what stops the
        // server default moving this event afterwards.
        ['lead', ['30'], ev => ev.leadOverride, 30],
        ['days', ['5', '1', '3'], ev => ev.days, [1, 3, 5]],
        ['interval', ['72'], ev => ev.intervalHours, 72]
    ];

    for (const [field, values, read, expected] of cases) {
        test(`${field} select updates the event`, async () => {
            const h = createHarness({ guilds: guild() });
            const i = await h.send(admin({ kind: 'stringSelect', customId: `evt:ev-1:${field}`, values }));
            assert.deepEqual(read(saved(h).events[0]), expected);
            assertPersisted(h);
            assert.equal(onlyCall(i).method, 'update');
        });
    }

    test('switching to weekly adds the weekday picker; interval adds the interval picker', async () => {
        const h = createHarness({ guilds: guild() });
        const weekly = await h.send(admin({ kind: 'stringSelect', customId: 'evt:ev-1:type', values: ['weekly'] }));
        assert.ok(customIds(onlyCall(weekly).payload).includes('evt:ev-1:days'));

        const interval = await h.send(admin({ kind: 'stringSelect', customId: 'evt:ev-1:type', values: ['interval'] }));
        assert.ok(customIds(onlyCall(interval).payload).includes('evt:ev-1:interval'));

        const once = await h.send(admin({ kind: 'stringSelect', customId: 'evt:ev-1:type', values: ['once'] }));
        assert.ok(customIds(onlyCall(once).payload).includes('evt:ev-1:setdate'));
    });

    test('selects for a deleted event say it no longer exists', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'stringSelect', customId: 'evt:gone:lead', values: ['5'] }));
        assert.equal(onlyCall(i).payload.content, '⚠️ That event no longer exists.');
    });
});

describe('event editor modals', () => {
    test('name/time modal updates name, time and message', async () => {
        const h = createHarness({ guilds: guild([event({ message: 'old' })]) });
        const i = await h.send(
            admin({
                kind: 'modal',
                customId: 'evt:ev-1:nametime',
                fields: { name: 'Bear 2', time: '21:40', message: '' }
            })
        );
        const ev = saved(h).events[0];
        assert.deepEqual([ev.name, ev.time, ev.message], ['Bear 2', '21:40', null]);
        assertPersisted(h);
        assert.equal(onlyCall(i).method, 'update');
    });

    test('blank name keeps the current name', async () => {
        const h = createHarness({ guilds: guild() });
        await h.send(
            admin({ kind: 'modal', customId: 'evt:ev-1:nametime', fields: { name: ' ', time: '13:00', message: '' } })
        );
        assert.equal(saved(h).events[0].name, 'Bear Trap');
    });

    test('name/time modal rejects an invalid time', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(
            admin({ kind: 'modal', customId: 'evt:ev-1:nametime', fields: { name: 'X', time: 'noon', message: '' } })
        );
        assert.equal(onlyCall(i).payload.content, '❌ Invalid time `noon`. Use 24h `HH:MM`.');
        assert.equal(saved(h).events[0].time, '12:00');
    });

    test('date modal saves a valid date', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'once' })]) });
        await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:setdate', fields: { date: '2026-10-01' } }));
        assert.equal(saved(h).events[0].date, '2026-10-01');
        assertPersisted(h);
    });

    test('date modal rejects a malformed date', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'once' })]) });
        const i = await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:setdate', fields: { date: '01/10/2026' } }));
        assert.equal(onlyCall(i).payload.content, '❌ Invalid date `01/10/2026`. Use `YYYY-MM-DD`.');
        assert.equal(saved(h).events[0].date, null);
    });

    // KNOWN BUG (plan Phase 3): impossible dates pass validation.
    test('date modal currently accepts 2026-02-30 (known bug)', async () => {
        const h = createHarness({ guilds: guild([event({ type: 'once' })]) });
        await h.send(admin({ kind: 'modal', customId: 'evt:ev-1:setdate', fields: { date: '2026-02-30' } }));
        assert.equal(saved(h).events[0].date, '2026-02-30');
    });

    test('modals for a deleted event reply ephemerally', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'modal', customId: 'evt:gone:setdate', fields: { date: '2026-10-01' } }));
        assert.deepEqual(onlyCall(i).payload, {
            content: '⚠️ That event no longer exists.',
            flags: MessageFlags.Ephemeral
        });
    });
});

describe('guild settings', () => {
    test('Start Date shows the picker', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'set_start' }));
        assert.deepEqual(customIds(onlyCall(i).payload), ['start_today', 'start_tomorrow', 'start_day_after']);
    });

    for (const [customId, expected] of [
        ['start_today', '2026-09-15'],
        ['start_tomorrow', '2026-09-16'],
        ['start_day_after', '2026-09-17']
    ]) {
        test(`${customId} stores the UTC date`, async () => {
            // 23:30 UTC — a UTC+ user is already on the next local day; the stored date stays UTC.
            const h = createHarness({ guilds: guild(), now: new Date('2026-09-15T23:30:00Z') });
            const i = await h.send(admin({ kind: 'button', customId }));
            assert.equal(saved(h).startDate, expected);
            assert.deepEqual(onlyCall(i).payload, { content: `✅ Start set: ${expected} (UTC)`, components: [] });
            assertPersisted(h);
        });
    }

    test('Channel shows a channel picker and the selection is saved', async () => {
        const h = createHarness({ guilds: guild() });
        const picker = await h.send(admin({ kind: 'button', customId: 'set_channel' }));
        assert.deepEqual(customIds(onlyCall(picker).payload), ['channel_select']);

        const i = await h.send(admin({ kind: 'channelSelect', customId: 'channel_select', values: ['channel-9'] }));
        assert.equal(saved(h).channelId, 'channel-9');
        assert.deepEqual(onlyCall(i).payload, { content: '✅ Channel set', components: [] });
        assertPersisted(h);
    });

    test('Role shows a role picker and the selection is saved', async () => {
        const h = createHarness({ guilds: guild() });
        const picker = await h.send(admin({ kind: 'button', customId: 'set_role' }));
        // The select, plus an explicit button back to the fallback — because
        // deselecting inside a Discord dropdown is not a gesture anyone finds.
        assert.deepEqual(customIds(onlyCall(picker).payload), ['role_select', 'role_clear']);

        const i = await h.send(admin({ kind: 'roleSelect', customId: 'role_select', values: ['role-9'] }));
        assert.equal(saved(h).mentionRole, 'role-9');
        assert.deepEqual(onlyCall(i).payload, {
            content: '✅ Reminders will ping <@&role-9>.',
            components: []
        });
    });

    // The reported bug: the panel promises "defaults to @everyone", and once a role
    // had been picked there was no way back to it. Discord defaults a select to
    // `min_values: 1`, so an empty selection could not even be submitted — the only
    // route back was resetting the whole server.
    //
    // Fixed twice over, and the second half is the one that matters. `min_values: 0`
    // makes an empty selection legal, but nobody discovers that they are meant to
    // deselect inside a dropdown — the reviewer who reported this read "clear the
    // selection" and still did not know what to press. So each picker carries a
    // button that says where it goes back to.
    describe('an optional setting can be unset again', () => {
        for (const [what, button, expected] of [
            ['the mention role', 'role_clear', /Back to pinging `@everyone`/],
            ['the officer channel', 'leader_channel_clear', /Back to the reminder channel/],
            ['the leaders role', 'leader_role_clear', /Back to pinging whoever members are pinged by/]
        ]) {
            test(`${what} has a button that names where it goes back to`, async () => {
                const field =
                    { role_clear: 'mentionRole', leader_channel_clear: 'leaderChannelId' }[button] ?? 'leaderRole';
                const h = createHarness({ guilds: guild(undefined, { [field]: 'something' }) });

                const i = await h.send(admin({ kind: 'button', customId: button }));

                assert.equal(saved(h)[field], null);
                assert.match(onlyCall(i).payload.content, expected);
            });
        }

        // The native gesture works too, for anyone who does find it.
        const clear = (h, kind, customId) => h.send(admin({ kind, customId, values: [] }));

        test('the mention role goes back to @everyone', async () => {
            const h = createHarness({ guilds: guild(undefined, { mentionRole: 'role-9' }) });
            const i = await clear(h, 'roleSelect', 'role_select');

            assert.equal(saved(h).mentionRole, null);
            assert.match(onlyCall(i).payload.content, /Back to pinging `@everyone`/);
        });

        test('the officer channel goes back to the reminder channel', async () => {
            const h = createHarness({ guilds: guild(undefined, { leaderChannelId: 'officers' }) });
            const i = await clear(h, 'channelSelect', 'leader_channel_select');

            assert.equal(saved(h).leaderChannelId, null);
            assert.match(onlyCall(i).payload.content, /Back to the reminder channel/);
        });

        test('the leaders role goes back to the member mention', async () => {
            const h = createHarness({ guilds: guild(undefined, { leaderRole: 'officers' }) });
            const i = await clear(h, 'roleSelect', 'leader_role_select');

            assert.equal(saved(h).leaderRole, null);
            assert.match(onlyCall(i).payload.content, /Back to pinging whoever members are pinged by/);
        });

        test('and the panel says @everyone again', async () => {
            const h = createHarness({ guilds: guild(undefined, { mentionRole: 'role-9' }) });
            await clear(h, 'roleSelect', 'role_select');

            const panel = await h.send(admin({ kind: 'command', name: 'config' }));
            const role = toJSON(onlyCall(panel).payload.embeds[0]).fields.find(f => f.name.includes('Role'));
            assert.equal(role.value, '@everyone');
        });
    });

    test('settings on a new guild create its config', async () => {
        const h = createHarness();
        await h.send(admin({ kind: 'channelSelect', customId: 'channel_select', values: ['channel-1'] }));
        assert.equal(saved(h).channelId, 'channel-1');
        assert.deepEqual(saved(h).events, []);
    });
});

describe('/today', () => {
    // /today answers "when is the Bear Trap", so it lists event times. The ping
    // is shown beside them only when a lead is set.
    test('lists the event time, with the ping when there is a lead', async () => {
        const h = createHarness({
            guilds: guild([
                event({ id: 'a', name: 'Bear', time: '20:00', lead: 10 }),
                event({ id: 'b', name: 'Arena', time: '21:00', lead: 0 })
            ])
        });
        const i = await h.send({ kind: 'command', name: 'today', guildId: GID });
        const [today] = toJSON(onlyCall(i).payload.embeds[0]).fields;

        assert.match(today.value, /\*\*Bear\*\* — 20:00 UTC .* · ping 19:50/);
        assert.match(today.value, /\*\*Arena\*\* — 21:00 UTC/);
        assert.equal(/Arena.*ping/.test(today.value), false, 'no ping shown for a zero lead');
    });

    // The ping happens the evening before, but the event is tomorrow's — and it
    // is the event that decides which heading it appears under.
    test('an event just after midnight is listed under its own day', async () => {
        const h = createHarness({
            guilds: guild([event({ id: 'a', name: 'Midnight', time: '00:05', lead: 10 })])
        });
        const i = await h.send({ kind: 'command', name: 'today', guildId: GID });
        const [today, tomorrow] = toJSON(onlyCall(i).payload.embeds[0]).fields;

        assert.match(tomorrow.value, /\*\*Midnight\*\* — 00:05 UTC .* · ping 23:55/);
        assert.equal(/Midnight/.test(today.value), false, "not today, despite tonight's ping");
    });

    test('lists remaining reminders today and tomorrow in UTC', async () => {
        const h = createHarness({
            guilds: guild([
                event({ id: 'a', name: 'Evening', time: '20:00', lead: 0 }),
                event({ id: 'b', name: 'Morning', time: '07:00', lead: 0 }) // already passed today at 08:00
            ])
        });
        const i = await h.send({ kind: 'command', name: 'today', guildId: GID });
        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        const [today, tomorrow] = embed.fields;

        assert.equal(today.value, '🐻 **Evening** — 20:00 UTC (<t:1789502400:R>)');
        assert.equal(
            tomorrow.value,
            ['🐻 **Morning** — 07:00 UTC (<t:1789542000:R>)', '🐻 **Evening** — 20:00 UTC (<t:1789588800:R>)'].join(
                '\n'
            )
        );
        assert.equal(embed.description, undefined);
    });

    // Deliberately changed: with no channel this used to list nothing at all, on
    // the grounds that nothing is scheduled. But /today answers "when is the Bear
    // Trap", and hiding the schedule makes it useless exactly when somebody is
    // working out why nothing is arriving. It now shows the schedule and says
    // plainly that nothing will be sent.
    test('shows the schedule but warns when no channel is set', async () => {
        const h = createHarness({ guilds: guild([event({ time: '20:00' })], { channelId: null }) });
        const i = await h.send({ kind: 'command', name: 'today', guildId: GID });
        const embed = toJSON(onlyCall(i).payload.embeds[0]);

        assert.match(embed.description, /No announcement channel set/);
        assert.match(embed.fields[0].value, /Bear Trap/, 'the schedule is still the answer to the question');
    });
});

describe('standard events', () => {
    const seedButton = () => admin({ kind: 'button', customId: 'evt_seed' });

    test('seeds the catalog events', async () => {
        const h = createHarness({ guilds: guild([]) });
        const i = await h.send(seedButton());

        const events = saved(h).events;
        assert.equal(events.length, expandSeedSet().length);
        assert.equal(countGroups(events), 9);
        assert.match(onlyCall(i).payload.content, /Added \*\*9\*\* standard events/);
        assertPersisted(h);
    });

    // This message used to promise "nothing will be sent before then", which was
    // untrue: the catalog knows King's Castle is at 12:00, so four of the nine
    // arrive enabled and confirmed and the next tick sends them. An admin who
    // trusted it got reminders they had not chosen.
    test('and says how many start sending straight away, rather than promising silence', async () => {
        const h = createHarness({ guilds: guild([]) });
        const i = await h.send(seedButton());

        const live = countGroups(expandSeedSet().filter(ev => ev.enabled && ev.notify === 'reminder'));
        assert.ok(live > 0, 'the premise: some arrive live');
        assert.match(onlyCall(i).payload.content, new RegExp(`\\*\\*${live}\\*\\* run at hours`));
        assert.doesNotMatch(onlyCall(i).payload.content, /nothing will be sent/);

        // And the claim is true of the rows actually saved, not just of the catalog.
        const enabled = saved(h).events.filter(ev => ev.enabled && ev.notify === 'reminder');
        assert.equal(countGroups(enabled), live);
    });

    test('leaves a hand-built event alone', async () => {
        const h = createHarness({ guilds: guild() });
        await h.send(seedButton());

        const mine = saved(h).events.find(ev => ev.id === 'ev-1');
        assert.ok(mine, 'the hand-built Bear Trap survives');
        assert.equal(mine.presetKey, undefined, 'and is not mistaken for the preset one');
        assert.equal(countGroups(saved(h).events), 10);
    });

    // Pressing it again used to dead-end on "all 9 are already here". That is where
    // the way back belongs: 9 events a server did not build are only a fair offer if
    // declining them later is one press too.
    test('pressing it again offers the way back instead of a dead end', async () => {
        const h = createHarness({ guilds: guild([]) });
        await h.send(seedButton());
        const after = saved(h).events.length;

        const i = await h.send(seedButton());

        assert.equal(saved(h).events.length, after, 'no duplicates, and nothing removed yet');
        assert.deepEqual(customIds(onlyCall(i).payload), ['evt_seed_remove']);
        assert.match(onlyCall(i).payload.content, /has the \*\*9\*\* standard Kingshot events/);
    });

    // 16 of the 33 seeded rows arrive already timed and enabled, because the catalog
    // knows those hours. So the count has to mean "a person answered this", not
    // "this has a time" — otherwise it reads 8 of 9 on a server that answered nothing.
    test('and counts only the times a person actually answered', async () => {
        const h = createHarness({ guilds: guild([event()]) });
        await h.send(seedButton());

        const fresh = await h.send(seedButton());
        assert.doesNotMatch(onlyCall(fresh).payload.content, /leaders answered/, 'nothing answered yet');

        // Answer the per-occurrence times of two events, as a form or setup would.
        const config = saved(h);
        const waiting = config.events.filter(ev => ev.presetKey && !ev.timeConfirmed);
        const groups = [...new Set(waiting.map(ev => ev.groupId))].slice(0, 2);
        for (const ev of waiting) if (groups.includes(ev.groupId)) ev.timeConfirmed = true;
        await h.ctx.guildConfigs.save(GID, config);

        const i = await h.send(seedButton());

        assert.match(onlyCall(i).payload.content, /2 of them hold times your leaders answered/);
        assert.match(onlyCall(i).payload.content, /Your 1 own event stays exactly as it is/);
    });

    test('removing takes every standard event and no hand-built one', async () => {
        const h = createHarness({ guilds: guild([event()]) });
        await h.send(seedButton());

        await h.send(seedButton());
        const i = await h.send(admin({ kind: 'button', customId: 'evt_seed_remove' }));

        const left = saved(h).events;
        assert.equal(left.filter(ev => ev.presetKey).length, 0, 'the catalog is gone');
        assert.deepEqual(
            left.map(ev => ev.id),
            ['ev-1'],
            'and only the hand-built one remains'
        );
        assert.match(onlyCall(i).payload.content, /Removed \*\*9\*\* standard events/);
        assertPersisted(h);
    });

    // The claim that makes the offer fair: trying the standard events costs nothing,
    // so an admin can accept out of curiosity and still get their server back.
    test('so adding them and removing them again is a round trip', async () => {
        const mine = [event(), event({ id: 'ev-2', name: 'Gathering', time: '09:30' })];
        const h = createHarness({ guilds: guild(mine) });
        const before = structuredClone(saved(h));

        await h.send(seedButton());
        await h.send(seedButton());
        await h.send(admin({ kind: 'button', customId: 'evt_seed_remove' }));

        assert.deepEqual(saved(h).events, before.events, 'the server is exactly where it started');
    });

    test('an empty server still gets them added, not offered a removal', async () => {
        const h = createHarness({ guilds: guild([]) });

        const i = await h.send(seedButton());

        assert.equal(countGroups(saved(h).events), 9);
        assert.match(onlyCall(i).payload.content, /Added \*\*9\*\*/, 'the two branches have not been crossed');
    });

    test('refuses rather than overflowing the event limit', async () => {
        const many = Array.from({ length: 20 }, (_, n) => event({ id: `e${n}`, name: `E${n}` }));
        const h = createHarness({ guilds: guild(many) });
        const i = await h.send(seedButton());

        assert.match(onlyCall(i).payload.content, /would need 29 of 25 event slots/);
        assert.equal(saved(h).events.length, 20, 'nothing was added');
    });
});

describe('event groups', () => {
    async function seeded() {
        const h = createHarness({ guilds: guild([]) });
        await h.send(admin({ kind: 'button', customId: 'evt_seed' }));
        return h;
    }

    const groupIdFor = (h, presetKey) => saved(h).events.find(ev => ev.presetKey === presetKey).groupId;

    test('the chooser lists one option per event, not per phase', async () => {
        const h = await seeded();
        const i = await h.send(admin({ kind: 'button', customId: 'evt_edit' }));
        const select = toJSON(onlyCall(i).payload.components)[0].components[0];

        assert.equal(select.options.length, 9, '9 options for 21 rows');
        const swordland = select.options.find(o => o.label === 'Swordland Showdown');
        assert.match(swordland.value, /^g:/);
        assert.match(swordland.description, /5 phases.*2 set by the vote/);

        const bear = select.options.find(o => o.label === 'Bear Trap');
        assert.match(bear.description, /2 need a time/);
    });

    test('choosing one shows its phases', async () => {
        const h = await seeded();
        const i = await h.send(
            admin({
                kind: 'stringSelect',
                customId: 'evt_edit_select',
                values: [`g:${groupIdFor(h, 'swordland_showdown')}`]
            })
        );

        const { payload } = onlyCall(i);
        assert.match(payload.content, /Swordland Showdown.*5 phases/s);
        assert.equal(customIds(payload).filter(id => id.endsWith(':open')).length, 5);
    });

    test('enabling a group cannot wake a phase nobody has timed', async () => {
        const h = await seeded();
        const groupId = groupIdFor(h, 'bear_trap');
        // Off, then on again: the second press is the one that could wake them.
        await h.send(admin({ kind: 'button', customId: `grp:${groupId}:toggle` }));
        const i = await h.send(admin({ kind: 'button', customId: `grp:${groupId}:toggle` }));

        const rows = saved(h).events.filter(ev => ev.groupId === groupId);
        assert.ok(
            rows.every(ev => ev.enabled === false),
            'both Bear Trap runs still need a time, so both stay off'
        );
        assert.match(onlyCall(i).payload.content, /2 still need a time/);
    });

    test('enabling a group turns on the phases that are ready', async () => {
        const h = await seeded();
        const groupId = groupIdFor(h, 'kvk_battle_phase');
        await h.send(admin({ kind: 'button', customId: `grp:${groupId}:toggle` }));
        assert.ok(
            saved(h)
                .events.filter(ev => ev.groupId === groupId)
                .every(ev => !ev.enabled),
            'disabled'
        );

        await h.send(admin({ kind: 'button', customId: `grp:${groupId}:toggle` }));
        assert.ok(
            saved(h)
                .events.filter(ev => ev.groupId === groupId)
                .every(ev => ev.enabled),
            're-enabled'
        );
    });

    test('deleting a group removes every phase of it', async () => {
        const h = await seeded();
        const groupId = groupIdFor(h, 'sanctuary_battle');
        const i = await h.send(admin({ kind: 'button', customId: `grp:${groupId}:delete` }));

        // Derived: Sanctuary carries a row per battle the game allows, so the
        // number moves whenever the catalog's cap does.
        const phases = expandSeedSet().filter(ev => ev.presetKey === 'sanctuary_battle').length;

        assert.equal(saved(h).events.filter(ev => ev.groupId === groupId).length, 0);
        assert.equal(saved(h).events.length, expandSeedSet().length - phases, 'every Sanctuary phase went with it');
        assert.match(onlyCall(i).payload.content, new RegExp(`Sanctuary & Fortress.*${phases} phases`));
    });

    test('removing from the chooser also takes the whole event', async () => {
        const h = await seeded();
        await h.send(
            admin({ kind: 'stringSelect', customId: 'evt_remove_select', values: [`g:${groupIdFor(h, 'bear_trap')}`] })
        );
        assert.equal(saved(h).events.length, expandSeedSet().length - 2, 'both Bear Trap phases');
    });

    test('setting a phase time switches that phase on and leaves its siblings alone', async () => {
        const h = await seeded();
        const groupId = groupIdFor(h, 'bear_trap');
        const first = saved(h).events.find(ev => ev.groupId === groupId && ev.phaseKey === 'bear_1');

        const i = await h.send(
            admin({
                kind: 'modal',
                customId: `evt:${first.id}:nametime`,
                fields: { name: first.name, time: '19:30', message: '' }
            })
        );

        const after = saved(h).events.filter(ev => ev.groupId === groupId);
        const updated = after.find(ev => ev.phaseKey === 'bear_1');
        assert.equal(updated.time, '19:30');
        assert.equal(updated.timeConfirmed, true);
        assert.equal(updated.enabled, true);
        assert.match(onlyCall(i).payload.content, /is on, 19:30 UTC/);

        // The alliance runs two Bear Traps a day at different times, so timing
        // one must say nothing about the other.
        assert.equal(after.find(ev => ev.phaseKey === 'bear_2').enabled, false);
        assert.equal(after.filter(ev => ev.enabled).length, 1, 'only the phase that was given a time');
    });
});

describe('digest and lead settings', () => {
    const modal = times => admin({ kind: 'modal', customId: 'digest_modal', fields: { times } });

    test('setting summary times stores them sorted and de-duplicated', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(modal('20:00, 08:00 ,14:00, 08:00'));

        assert.deepEqual(saved(h).digestTimes, ['08:00', '14:00', '20:00']);
        assert.equal(saved(h).digestEnabled, true);
        assert.match(onlyCall(i).payload.content, /08:00, 14:00, 20:00 UTC/);
        assertPersisted(h);
    });

    // Blank is a real answer: some servers want only the timed reminders.
    test('blank turns the summary off without touching anything else', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(modal('   '));

        assert.equal(saved(h).digestEnabled, false);
        assert.equal(saved(h).events.length, 1, 'events untouched');
        assert.match(onlyCall(i).payload.content, /turned off.*Timed reminders still send/s);
    });

    test('a bad time is named and nothing is saved', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(modal('08:00, lunchtime, 25:00'));

        assert.match(onlyCall(i).payload.content, /Not a time: `lunchtime`, `25:00`/);
        assert.equal(saved(h).digestTimes, undefined);
    });

    test('too many summaries a day is refused', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(modal('06:00, 10:00, 14:00, 18:00, 22:00'));
        assert.match(onlyCall(i).payload.content, /At most 4 summaries a day/);
        assert.equal(saved(h).digestTimes, undefined);
    });

    test('the server lead applies to events that follow it, and says how many', async () => {
        // A seeded phase has no override, so it follows the server; a hand-set
        // one does not. The count is what tells an admin which is which.
        const follows = { ...event({ id: 'a' }), leadOverride: null };
        const h = createHarness({ guilds: guild([follows, event({ id: 'b', leadOverride: 30 })]) });
        const i = await h.send(admin({ kind: 'stringSelect', customId: 'default_lead_select', values: ['15'] }));

        assert.equal(saved(h).defaultLead, 15);
        assert.match(onlyCall(i).payload.content, /15 minutes before.*applied to 1 event/s);
    });

    test('the officer channel is stored and confirmed', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(
            admin({ kind: 'channelSelect', customId: 'leader_channel_select', values: ['officers'] })
        );

        assert.equal(saved(h).leaderChannelId, 'officers');
        assert.match(onlyCall(i).payload.content, /Leader-only phases go there now/);
    });

    test('the officer channel picker does not touch the member channel', async () => {
        const h = createHarness({ guilds: guild() });
        await h.send(admin({ kind: 'channelSelect', customId: 'leader_channel_select', values: ['officers'] }));
        assert.equal(saved(h).channelId, 'channel-1', 'the reminder channel is untouched');
    });

    test('the leaders role is stored separately from the mention role', async () => {
        const h = createHarness({ guilds: guild() });
        await h.send(admin({ kind: 'roleSelect', customId: 'leader_role_select', values: ['role-officers'] }));

        assert.equal(saved(h).leaderRole, 'role-officers');
        assert.equal(saved(h).mentionRole, null, 'the everyone-mention role is untouched');
    });
});

describe('warning when the bot cannot use a channel', () => {
    const { PermissionFlagsBits } = require('discord.js');
    const ALL = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];

    // The parts of a guild that checkRouting reads.
    const guildWith = perms => ({
        members: { me: { permissions: { has: () => false } } },
        channels: { cache: { get: () => ({ permissionsFor: () => ({ has: f => perms.includes(f) }) }) } },
        roles: { cache: { get: () => ({ mentionable: true }) } }
    });

    test('names the missing permission when the officer channel is set', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(
            admin({
                kind: 'channelSelect',
                customId: 'leader_channel_select',
                values: ['officers'],
                guild: guildWith([PermissionFlagsBits.ViewChannel])
            })
        );

        const { content } = onlyCall(i).payload;
        assert.match(content, /Officer channel set/, 'the setting still succeeded');
        assert.match(content, /Missing: Send Messages, Embed Links/);
        assert.equal(saved(h).leaderChannelId, 'officers', 'and was stored — permissions can be granted after');
    });

    test('says nothing when the bot can post there', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(
            admin({
                kind: 'channelSelect',
                customId: 'leader_channel_select',
                values: ['officers'],
                guild: guildWith(ALL)
            })
        );
        assert.doesNotMatch(onlyCall(i).payload.content, /cannot post/);
    });

    // Every existing test runs without a guild on the interaction; none of them
    // should have started failing because of this.
    test('an interaction with no guild still works', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'channelSelect', customId: 'channel_select', values: ['c9'] }));
        assert.equal(onlyCall(i).payload.content, '✅ Channel set');
        assert.equal(saved(h).channelId, 'c9');
    });
});

describe('editing a seeded phase', () => {
    const seeded = async () => {
        const h = createHarness({ guilds: guild([]) });
        await h.send(admin({ kind: 'button', customId: 'evt_seed' }));
        return h;
    };
    const phaseOf = (h, key) => saved(h).events.find(ev => ev.phaseKey === key);

    test('the wording is editable, and nothing else about it is', async () => {
        const h = await seeded();
        const battle = phaseOf(h, 'battle_legion_1');

        const opened = await h.send(admin({ kind: 'button', customId: `evt:${battle.id}:message` }));
        assert.equal(onlyCall(opened).method, 'showModal');

        const i = await h.send(
            admin({
                kind: 'modal',
                customId: `evt:${battle.id}:message`,
                fields: { message: 'Legion 1 — be online, shields down!' }
            })
        );

        assert.equal(phaseOf(h, 'battle_legion_1').message, 'Legion 1 — be online, shields down!');
        assert.match(onlyCall(i).payload.content, /Legion 1 — be online, shields down!/);
        assertPersisted(h);
    });

    test('clearing the wording falls back to the catalog default', async () => {
        const h = await seeded();
        const battle = phaseOf(h, 'battle_legion_1');

        await h.send(admin({ kind: 'modal', customId: `evt:${battle.id}:message`, fields: { message: '   ' } }));
        assert.equal(phaseOf(h, 'battle_legion_1').message, null);
    });

    // Opening a phase from its group goes to the narrower editor, not the one
    // built for hand-made events.
    test('opening a phase from its group shows the catalog editor', async () => {
        const h = await seeded();
        const battle = phaseOf(h, 'battle_legion_1');
        const i = await h.send(admin({ kind: 'button', customId: `evt:${battle.id}:open` }));

        const { payload } = onlyCall(i);
        assert.match(payload.content, /from the catalog/);
        assert.match(payload.content, /Set by the officer form/);
        assert.ok(!customIds(payload).some(id => id.endsWith(':type') || id.endsWith(':delete')));
    });

    test('a seeded interval phase can still be given its time here', async () => {
        const h = await seeded();
        const bear = phaseOf(h, 'bear_1');

        const i = await h.send(
            admin({
                kind: 'modal',
                customId: `evt:${bear.id}:nametime`,
                fields: { name: bear.name, time: '20:00', message: '' }
            })
        );

        assert.equal(phaseOf(h, 'bear_1').time, '20:00');
        assert.equal(phaseOf(h, 'bear_1').enabled, true);
        assert.match(onlyCall(i).payload.content, /is on, 20:00 UTC/);
    });
});
