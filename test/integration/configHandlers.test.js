const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');

const { MAX_EVENTS } = require('../../src/config/constants');
const { rotationWeek } = require('../../src/domain/schedule');
const { startDateParts } = require('../../src/lib/time');
const { createHarness } = require('../helpers/routeHarness');
const { onlyCall, toJSON } = require('../helpers/fakeInteraction');

const GID = 'guild-1';

function event(props = {}) {
    return {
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
function assertPersisted(h) {
    assert.equal(h.ctx.scheduler.calls.at(-1).method, 'schedule');
    assert.equal(h.ctx.scheduler.calls.at(-1).guildId, GID);
    assert.equal(h.ctx.panels.calls.at(-1).method, 'refresh');
    assert.deepEqual(h.ctx.scheduler.calls.at(-1).config, saved(h));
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
            'set_channel',
            'set_role',
            'set_start',
            'set_cycle'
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
                    ['ev-1', 'Bear Trap', '🐻 Bear Trap — daily 12:00 UTC, 10m before'],
                    ['ev-2', 'Arena', '⚔️ Arena — daily 12:00 UTC, 10m before']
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
    test('the button offers all four weeks', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'set_cycle' }));

        const { payload } = onlyCall(i);
        assert.deepEqual(customIds(payload), ['cycle_week_1', 'cycle_week_2', 'cycle_week_3', 'cycle_week_4']);
        assert.ok(!saved(h).cycleAnchorDate, 'opening the picker is not yet choosing');
    });

    test('week 1 stores the Monday of the current week', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'cycle_week_1' }));

        assert.equal(saved(h).cycleAnchorDate, '2026-09-14');
        assert.match(onlyCall(i).payload.content, /week 1 of the rotation/);
    });

    // The case that was unreachable before: joining mid-rotation.
    test('week 3 back-dates the anchor by two weeks', async () => {
        const h = createHarness({ guilds: guild() });
        const i = await h.send(admin({ kind: 'button', customId: 'cycle_week_3' }));

        assert.equal(saved(h).cycleAnchorDate, '2026-08-31');
        assert.match(onlyCall(i).payload.content, /week 3 of the rotation \(week 1 began 2026-08-31 UTC\)/);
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
        ['lead', ['30'], ev => ev.lead, 30],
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
        assert.deepEqual(customIds(onlyCall(picker).payload), ['role_select']);

        const i = await h.send(admin({ kind: 'roleSelect', customId: 'role_select', values: ['role-9'] }));
        assert.equal(saved(h).mentionRole, 'role-9');
        assert.deepEqual(onlyCall(i).payload, { content: '✅ Role set', components: [] });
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

    test('warns and lists nothing when no channel is set', async () => {
        const h = createHarness({ guilds: guild([event()], { channelId: null }) });
        const i = await h.send({ kind: 'command', name: 'today', guildId: GID });
        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        assert.match(embed.description, /No announcement channel set/);
        assert.equal(embed.fields[0].value, '🎉 Nothing left today.');
        assert.equal(embed.fields[1].value, '— Nothing scheduled.');
    });
});
