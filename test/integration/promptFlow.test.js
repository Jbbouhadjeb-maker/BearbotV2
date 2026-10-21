// A full Swordland occurrence, end to end: the form is posted, leaders answer,
// members are told, the battles fire at what was entered — and the NEXT
// occurrence starts from nothing rather than from last cycle's hour.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { expandSeedSet } = require('../../src/domain/catalog');
const { firesInRange } = require('../../src/domain/schedule');
const { silentLogger } = require('../../src/lib/logger');
const { createReminderScheduler } = require('../../src/scheduler/reminderScheduler');
const { createMemoryGuildConfigStore } = require('../helpers/fakeContext');
const { createHarness } = require('../helpers/routeHarness');
const { fakeInteraction, onlyCall, finalCall, toJSON } = require('../helpers/fakeInteraction');

const GID = 'guild-1';

// 2026-09-07 is a Monday and rotation week 1, so Swordland runs:
// vote Mon/Tue, registration Wed/Thu, battles Sunday the 13th.
const CONFIG = {
    startDate: '2026-09-01',
    cycleAnchorDate: '2026-09-07',
    channelId: 'channel-1',
    leaderChannelId: 'officers',
    leaderRole: 'role-officers',
    mentionRole: null,
    digestEnabled: false, // the digest is tested elsewhere; keep this about the form
    defaultLead: 10
};

const swordland = () => expandSeedSet().filter(ev => ev.presetKey === 'swordland_showdown');
const guild = (events = swordland()) => ({ [GID]: { ...CONFIG, events } });

const admin = spec => ({ admin: true, guildId: GID, ...spec });
const saved = h => h.ctx.guildConfigs.dump()[GID];
const phase = (h, key) => saved(h).events.find(ev => ev.phaseKey === key);

const promptId = events => events.find(ev => ev.notify === 'prompt').id;

// `set:<count>:<page>` — a form asking for more than five times asks in pages, so
// the count and page ride in the customId rather than being stored anywhere.
const setTimes = (h, events, fields, { count = Object.keys(fields).length, page = 1 } = {}) =>
    h.send(admin({ kind: 'modal', customId: `pmt:${promptId(events)}:set:${count}:${page}`, fields }));

describe('the officer form', () => {
    test('opens a modal asking for each time it collects', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        const i = await h.send(admin({ kind: 'button', customId: `pmt:${promptId(events)}:open` }));

        const modal = toJSON(onlyCall(i).payload);
        assert.deepEqual(
            modal.components.map(r => r.components[0].custom_id),
            ['legion_1_time', 'legion_2_time']
        );
        assert.match(modal.components[0].components[0].label, /Legion 1 battle time \(UTC\)/);
    });

    test('submitting times both battles and switches them on', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });

        const one = phase(h, 'battle_legion_1');
        const two = phase(h, 'battle_legion_2');
        assert.deepEqual([one.time, one.timeConfirmed, one.enabled], ['20:00', true, true]);
        assert.deepEqual([two.time, two.timeConfirmed, two.enabled], ['21:30', true, true]);
    });

    test('members are told immediately, with the times', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });

        const posted = h.ctx.client.sent.at(-1);
        assert.equal(posted.channelId, 'channel-1', 'the members’ channel, not the officers’');

        const embed = posted.content.embeds[0].toJSON();
        assert.match(embed.fields[0].value, /Legion 1 battle time\*\* — 20:00 UTC/);
        assert.match(embed.fields[0].value, /Legion 2 battle time\*\* — 21:30 UTC/);
        assert.match(embed.description, /submit your battle request/i);
    });

    test('the officer message keeps its button, so a typo is fixable', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        const i = await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });

        const { method, payload } = finalCall(i);
        assert.equal(method, 'editReply', 'the form is rewritten in place, through the deferral');
        assert.match(toJSON(payload.components)[0].components[0].label, /Change times/);
        assert.match(toJSON(payload.embeds[0]).description, /Times set/);
    });

    test('a correction reschedules and tells members again', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });
        await setTimes(h, events, { legion_1_time: '19:00', legion_2_time: '21:30' });

        assert.equal(phase(h, 'battle_legion_1').time, '19:00');
        assert.equal(h.ctx.client.sent.length, 2, 'members hear the corrected time too');
    });

    // Half-setting would schedule one battle and leave the other dormant, which
    // is worse than neither: members would turn up for one and miss the other.
    test('one bad time rejects the whole submission', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        const i = await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: 'evening' });

        assert.match(finalCall(i).payload.content, /Legion 2 battle time: `evening`/);
        assert.equal(phase(h, 'battle_legion_1').timeConfirmed, false, 'the valid one was not applied either');
        assert.equal(h.ctx.client.sent.length, 0, 'and members were told nothing');
    });

    test('a form whose event has been deleted says so', async () => {
        const h = createHarness({ guilds: guild([]) });
        const i = await h.send(admin({ kind: 'button', customId: 'pmt:gone:open' }));
        assert.match(onlyCall(i).payload.content, /no longer available/);
    });
});

describe('the occurrence lifecycle', () => {
    const WEEK_1_REGISTRATION = '2026-09-09T00:00:30.000Z'; // Wednesday, week 1
    const WEEK_3_REGISTRATION = '2026-09-23T00:00:30.000Z'; // Wednesday, week 3
    const WEEK_1_BATTLE = new Date('2026-09-13T00:00:00.000Z'); // Sunday

    function schedulerFor(events) {
        const sent = [];
        const store = createMemoryGuildConfigStore({ [GID]: { ...CONFIG, events } });
        const client = {
            channels: {
                fetch: async id => ({
                    name: `chan-${id}`,
                    send: async content => sent.push({ channelId: id, content })
                })
            }
        };
        const clockRef = { now: new Date('2026-09-08T23:59:30.000Z') };
        const scheduler = createReminderScheduler({
            client,
            store,
            logger: silentLogger,
            clock: () => clockRef.now
        });
        scheduler.schedule(GID, { ...CONFIG, events });
        return { sent, store, scheduler, at: t => (clockRef.now = new Date(t)) };
    }

    test('the form is posted to the officers at the start of registration day', async () => {
        const s = schedulerFor(swordland());
        await s.scheduler.tick(); // baseline
        s.at(WEEK_1_REGISTRATION);
        await s.scheduler.tick();

        assert.equal(s.sent.length, 1);
        assert.equal(s.sent[0].channelId, 'officers');
        assert.equal(s.sent[0].content.content, '<@&role-officers>');
        assert.match(toJSON(s.sent[0].content.embeds[0]).description, /Set the times below/i);
        s.scheduler.stop();
    });

    // The reason a per-occurrence time can live on the row at all. Without this,
    // week 3 would announce a battle at the hour week 1 happened to use.
    test('the form clears last occurrence’s times when it fires again', async () => {
        const events = swordland();
        for (const ev of events) {
            if (ev.timeSource) Object.assign(ev, { time: '20:00', timeConfirmed: true, enabled: true });
        }

        const s = schedulerFor(events);
        const stored = () => s.store.dump()[GID].events.find(e => e.phaseKey === 'battle_legion_1');
        assert.equal(stored().enabled, true, 'armed from the previous occurrence');

        await s.scheduler.tick();
        s.at(WEEK_3_REGISTRATION);
        await s.scheduler.tick();

        assert.equal(stored().timeConfirmed, false, 'the old time no longer counts as an answer');
        assert.equal(stored().enabled, false, 'and cannot fire');
        s.scheduler.stop();
    });

    test('an unanswered form leaves the battle silent', () => {
        const battle = swordland().find(ev => ev.phaseKey === 'battle_legion_1');
        const to = new Date(WEEK_1_BATTLE.getTime() + 86400000);
        assert.deepEqual(firesInRange(battle, CONFIG, WEEK_1_BATTLE, to), [], 'no answer, no reminder');
    });

    test('an answered form makes the battle fire at what was entered', () => {
        const battle = { ...swordland().find(ev => ev.phaseKey === 'battle_legion_1') };
        Object.assign(battle, { time: '20:00', timeConfirmed: true, enabled: true });

        const to = new Date(WEEK_1_BATTLE.getTime() + 86400000);
        const [fire] = firesInRange(battle, CONFIG, WEEK_1_BATTLE, to);
        assert.equal(fire.toISOString(), '2026-09-13T19:50:00.000Z', '20:00 less the 10-minute lead');
    });

    test('the form itself never reaches members', () => {
        const prompt = swordland().find(ev => ev.notify === 'prompt');
        assert.equal(prompt.audience, 'leaders');
        assert.equal(prompt.time, '00:00');
        assert.equal(prompt.leadOverride, 0, 'a lead would post it the day before');
    });
});

// Sanctuary can hold several battles in a day, and how many depends on how many
// sanctuaries the alliance registered for — so the form asks how many before it
// asks when, and the reward window follows the LAST of them.
describe('a form whose times are a list', () => {
    const sanctuary = () => expandSeedSet().filter(ev => ev.presetKey === 'sanctuary_battle');
    const sanctuaryGuild = (events = sanctuary()) => ({ [GID]: { ...CONFIG, events } });

    const times = (events, list) => Object.fromEntries(list.map((time, i) => [`sanctuary_time_${i + 1}`, time]));

    // The whole chain: how many, then the times, in pages of five.
    async function answer(h, events, list) {
        const id = promptId(events);
        await h.send(admin({ kind: 'button', customId: `pmt:${id}:count:${list.length}` }));

        for (let page = 1; (page - 1) * 5 < list.length; page++) {
            const slice = list.slice((page - 1) * 5, page * 5);
            const fields = Object.fromEntries(
                slice.map((time, i) => [`sanctuary_time_${(page - 1) * 5 + i + 1}`, time])
            );
            await h.send(admin({ kind: 'modal', customId: `pmt:${id}:set:${list.length}:${page}`, fields }));
        }
    }

    test('asks how many before it asks when', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        const i = await h.send(admin({ kind: 'button', customId: `pmt:${promptId(events)}:open` }));

        const { payload } = onlyCall(i);
        assert.match(toJSON(payload.embeds[0]).description, /How many \*\*battles\*\* are you running\?/);
        assert.deepEqual(
            toJSON(payload.components).flatMap(r => r.components.map(c => c.label)),
            ['1', '2', '3', '4', '5', '6', '7', '8']
        );
    });

    test('then asks for exactly that many', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        const i = await h.send(admin({ kind: 'button', customId: `pmt:${promptId(events)}:count:3` }));

        assert.deepEqual(
            toJSON(onlyCall(i).payload).components.map(r => r.components[0].custom_id),
            ['sanctuary_time_1', 'sanctuary_time_2', 'sanctuary_time_3']
        );
    });

    // The reported shape, with the numbers from it.
    test('three battles fire at their own hours', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        await answer(h, events, ['13:00', '14:00', '17:00']);

        assert.deepEqual(
            [1, 2, 3].map(n => phase(h, `battle_${n}`).time),
            ['13:00', '14:00', '17:00']
        );
        assert.ok([1, 2, 3].every(n => phase(h, `battle_${n}`).enabled));
    });

    test('and the ones this week is not running stay silent', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        await answer(h, events, ['13:00', '14:00', '17:00']);

        for (const n of [4, 5, 6, 7, 8]) {
            assert.equal(phase(h, `battle_${n}`).enabled, false, `battle ${n}`);
            assert.equal(phase(h, `battle_${n}`).timeConfirmed, false, `battle ${n}`);
        }
    });

    // One officer message after the last battle, listing every window — not one
    // per battle, which at eight battles would be eight pings.
    test('one reward reminder follows the last battle, naming each window', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        await answer(h, events, ['13:00', '14:00', '17:00']);

        const rewards = phase(h, 'rewards');
        assert.equal(rewards.time, '17:30', 'the last battle plus 30 minutes');
        // The hours in the message are worked out for 17:30, so it must be SENT at
        // 17:30: a lead would make every figure wrong by exactly that much.
        assert.equal(rewards.leadOverride, 0, 'no lead, or the arithmetic lies');
        assert.match(rewards.message, /13:00 — 19½h left/);
        assert.match(rewards.message, /14:00 — 20½h left/);
        assert.match(rewards.message, /17:00 — 23½h left/);
        assert.equal(rewards.enabled, true);
    });

    test('a single battle still gets a window summary', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        await answer(h, events, ['20:00']);

        assert.equal(phase(h, 'rewards').time, '20:30');
        assert.match(phase(h, 'rewards').message, /20:00 — 23½h left/);
    });

    // A late battle puts its reward window after midnight, which is a real time
    // rather than 24:20.
    test('an offset past midnight wraps rather than overflowing', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        await answer(h, events, ['23:50']);

        assert.equal(phase(h, 'rewards').time, '00:20');
    });

    test('a correction moves the summary with it', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        await answer(h, events, ['13:00', '17:00']);
        await answer(h, events, ['09:00', '10:00']);

        assert.equal(phase(h, 'rewards').time, '10:30');
        assert.match(phase(h, 'rewards').message, /09:00 — 22½h left/);
    });

    // More than five needs two modals, because Discord allows five inputs in one.
    test('more than five times is asked in two pages', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        const id = promptId(events);
        await h.send(admin({ kind: 'button', customId: `pmt:${id}:count:7` }));

        const first = await h.send(
            admin({
                kind: 'modal',
                customId: `pmt:${id}:set:7:1`,
                fields: times(events, ['10:00', '11:00', '12:00', '13:00', '14:00'])
            })
        );
        assert.match(finalCall(first).payload.content, /Saved 5 of 7\. 2 to go/);
        assert.deepEqual(
            toJSON(finalCall(first).payload.components).flatMap(r => r.components.map(c => c.custom_id)),
            [`pmt:${id}:page:7:2`]
        );
    });

    // The hole the first draft of this would have opened: committing to seven and
    // abandoning the second page must leave two visibly outstanding, not silent.
    test('abandoning the second page leaves the rest outstanding, not missing', async () => {
        const { outstandingTimes } = require('../../src/domain/catalog');
        const events = sanctuary();
        const h = createHarness({ guilds: sanctuaryGuild(events) });
        const id = promptId(events);

        await h.send(admin({ kind: 'button', customId: `pmt:${id}:count:7` }));
        await h.send(
            admin({
                kind: 'modal',
                customId: `pmt:${id}:set:7:1`,
                fields: times(events, ['10:00', '11:00', '12:00', '13:00', '14:00'])
            })
        );

        const config = saved(h);
        const form = config.events.find(ev => ev.notify === 'prompt');
        assert.equal(form.expectedCount, 7, 'the count was written before the times');
        assert.deepEqual(
            outstandingTimes(form, config.events).map(ev => ev.phaseKey),
            ['battle_6', 'battle_7'],
            'two still named, rather than quietly not happening'
        );
        assert.equal(phase(h, 'rewards').enabled, false, 'and nothing is announced until they are in');
    });

    // The reason this event was rearranged: a form on the battle day left no
    // margin for the 01:00 summary to know the time.
    test('the form is asked a day before the battle', () => {
        const rows = sanctuary();
        const form = rows.find(ev => ev.notify === 'prompt');

        assert.equal(form.days[0], 4, 'Thursday');
        assert.equal(rows.find(ev => ev.phaseKey === 'battle_1').days[0], 5, 'Friday');
    });
});

// Two ways into a per-occurrence time now: the officer form, and a guided-setup step
// for a form whose day has already gone. They must leave the server in the SAME
// state — two writers would be two places to get the reset, the offsets, the
// not-running-this-week rows and the reward summary wrong.
describe('answering through setup and through the form', () => {
    const FRIDAY = new Date('2026-10-02T12:00:00.000Z');

    // Week 3 on a Friday: Swordland's Wednesday form is overdue, its battles Sunday.
    const midWeek = () => {
        const events = expandSeedSet();
        for (const ev of events) if (ev.timeSource?.match(/bear|viking/)) ev.timeConfirmed = true;
        return { [GID]: { ...CONFIG, startDate: '2026-10-01', cycleAnchorDate: '2026-09-14', events } };
    };

    const promptIn = h =>
        h.ctx.guildConfigs
            .dump()
            [GID].events.find(ev => ev.presetKey === 'swordland_showdown' && ev.notify === 'prompt');

    // Ids and `timeSetBy` differ by construction; everything else must not.
    const comparable = config =>
        config.events
            .filter(ev => ev.presetKey === 'swordland_showdown')
            .map(({ id: _id, groupId: _g, timeSetBy: _s, ...rest }) => rest);

    test('leave the server in the same state', async () => {
        const viaForm = createHarness({ guilds: midWeek(), now: FRIDAY });
        await viaForm.send(
            admin({
                kind: 'modal',
                customId: `pmt:${promptIn(viaForm).id}:set:2:1`,
                fields: { legion_1_time: '20:00', legion_2_time: '21:30' }
            })
        );

        const viaSetup = createHarness({ guilds: midWeek(), now: FRIDAY });
        await viaSetup.send(
            admin({
                kind: 'modal',
                customId: `stp:form:${promptIn(viaSetup).id}:set:2:1`,
                fields: { legion_1_time: '20:00', legion_2_time: '21:30' }
            })
        );

        assert.deepEqual(
            comparable(viaSetup.ctx.guildConfigs.dump()[GID]),
            comparable(viaForm.ctx.guildConfigs.dump()[GID])
        );
    });

    test('and both announce to members', async () => {
        for (const prefix of ['pmt:', 'stp:form:']) {
            const h = createHarness({ guilds: midWeek(), now: FRIDAY });
            const id = promptIn(h).id;
            const customId = prefix === 'pmt:' ? `pmt:${id}:set:2:1` : `stp:form:${id}:set:2:1`;

            await h.send(
                admin({ kind: 'modal', customId, fields: { legion_1_time: '20:00', legion_2_time: '21:30' } })
            );
            const announced = h.ctx.client.sent.filter(m => m.channelId === CONFIG.channelId);
            assert.equal(announced.length, 1, `${prefix} did not announce`);
            assert.match(announced[0].content.embeds[0].toJSON().fields[0].value, /20:00/);
        }
    });

    // Only the last screen differs, which is the whole reason the writer is shared.
    test('but land the admin somewhere different, which is the only difference', async () => {
        const viaForm = createHarness({ guilds: midWeek(), now: FRIDAY });
        const a = await viaForm.send(
            admin({
                kind: 'modal',
                customId: `pmt:${promptIn(viaForm).id}:set:2:1`,
                fields: { legion_1_time: '20:00', legion_2_time: '21:30' }
            })
        );
        assert.match(toJSON(finalCall(a).payload.embeds[0]).description, /Times set/, 'the officer form, rewritten');

        const viaSetup = createHarness({ guilds: midWeek(), now: FRIDAY });
        const b = await viaSetup.send(
            admin({
                kind: 'modal',
                customId: `stp:form:${promptIn(viaSetup).id}:set:2:1`,
                fields: { legion_1_time: '20:00', legion_2_time: '21:30' }
            })
        );
        const back = toJSON(finalCall(b).payload.embeds[0]);
        assert.doesNotMatch(back.description ?? '', /Times set/, 'not the officer form');
        assert.match(back.description ?? '', /Step \d+ of \d+|Everything required/, 'a setup screen');
    });

    // A step screen is built to be SENT, so it carries the ephemeral flag. Editing
    // a message is a different endpoint that does not take it, and whether a message
    // is private is settled when it is created and cannot be changed afterwards.
    test('and the setup screen is edited in without the flag it was built to be sent with', async () => {
        const h = createHarness({ guilds: midWeek(), now: FRIDAY });
        const i = await h.send(
            admin({
                kind: 'modal',
                customId: `stp:form:${promptIn(h).id}:set:2:1`,
                fields: { legion_1_time: '20:00', legion_2_time: '21:30' }
            })
        );

        assert.equal(finalCall(i).payload.flags, undefined);
    });
});

// The three-second limit, which is what actually broke in production: a real
// submission spent its whole budget on four Discord round trips and came back
// `10062 Unknown interaction` — the save and the @everyone post had both gone
// through, and only the officer's confirmation was lost.
//
// Asserted as call ORDER rather than elapsed time. The invariant is that nothing
// talks to Discord before the interaction is acknowledged; a stopwatch here would
// only measure the test runner.
describe('answering inside the three-second limit', () => {
    const sanctuary = () => expandSeedSet().filter(ev => ev.presetKey === 'sanctuary_battle');

    // Records the interaction's responses and the handler's outbound Discord calls
    // on ONE timeline, which is the only way to see which came first.
    function instrument(h) {
        const timeline = [];
        h.ctx.panels.refresh = async () => {
            timeline.push('panelEdit');
        };
        h.ctx.client.channels.fetch = async id => ({
            id,
            name: `chan-${id}`,
            isTextBased: () => true,
            send: async content => {
                timeline.push('channelSend');
                h.ctx.client.sent.push({ channelId: id, content });
            }
        });
        return timeline;
    }

    function watch(interaction, timeline) {
        for (const method of ['deferUpdate', 'editReply', 'followUp', 'reply', 'update', 'showModal']) {
            const original = interaction[method].bind(interaction);
            interaction[method] = async (...args) => {
                timeline.push(method);
                return original(...args);
            };
        }
        return interaction;
    }

    const run = async (h, timeline, spec) => {
        const interaction = watch(fakeInteraction(admin(spec)), timeline);
        await h.route(interaction, h.ctx);
        return interaction;
    };

    const submission = events => ({
        kind: 'modal',
        customId: `pmt:${promptId(events)}:set:2:1`,
        fields: { legion_1_time: '20:00', legion_2_time: '21:30' }
    });

    test('the submission is acknowledged before anything reaches Discord', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        const timeline = instrument(h);

        await run(h, timeline, submission(events));

        assert.equal(timeline[0], 'deferUpdate', 'nothing may precede the acknowledgement');
        assert.ok(
            timeline.indexOf('deferUpdate') < timeline.indexOf('channelSend'),
            'the @everyone post used to run first and spend the budget'
        );
        assert.ok(timeline.indexOf('deferUpdate') < timeline.indexOf('panelEdit'), 'and so did the panel edit');
    });

    test('and the officer is confirmed before members are told', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        const timeline = instrument(h);

        await run(h, timeline, submission(events));

        assert.ok(
            timeline.indexOf('editReply') < timeline.indexOf('channelSend'),
            'their form should not wait on a broadcast to another channel'
        );
    });

    // A modal cannot be deferred — it has to BE the first response — so this step
    // could not be fixed the way the submission was. Its save had to stop talking
    // to Discord instead.
    test('the count step opens its modal with no Discord call in front of it', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: guild(events) });
        const timeline = instrument(h);

        await run(h, timeline, { kind: 'button', customId: `pmt:${promptId(events)}:count:4` });

        assert.deepEqual(timeline, ['showModal'], 'no panel edit, no send — just the modal');
    });

    test('but the count is still saved, so an abandoned second page leaves the rest outstanding', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: guild(events) });
        instrument(h);

        await h.send(admin({ kind: 'button', customId: `pmt:${promptId(events)}:count:4` }));

        assert.equal(
            saved(h).events.find(ev => ev.notify === 'prompt').expectedCount,
            4,
            'skipping the panel refresh must not skip the write'
        );
    });

    test('a failing announcement no longer costs the officer their confirmation', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        h.ctx.client.channels.fetch = async () => {
            throw new Error('Missing Access');
        };

        const i = await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });

        assert.equal(finalCall(i).method, 'editReply', 'the form was still rewritten');
        assert.equal(phase(h, 'battle_legion_1').time, '20:00', 'and the times were still saved');
    });
});

// Whether members hear about a submission at all.
//
// This exists because the 10062 above left the officer looking at a form that
// seemed to have failed while members had already been pinged — so the natural
// next move, pressing the button again, pinged the whole server twice.
describe('when a re-submission is worth telling members about', () => {
    const sanctuary = () => expandSeedSet().filter(ev => ev.presetKey === 'sanctuary_battle');
    const sent = h => h.ctx.client.sent.filter(m => m.channelId === CONFIG.channelId);

    const sanctuaryTimes = (h, events, list) =>
        h.send(
            admin({
                kind: 'modal',
                customId: `pmt:${promptId(events)}:set:${list.length}:1`,
                fields: Object.fromEntries(list.map((time, n) => [`sanctuary_time_${n + 1}`, time]))
            })
        );

    test('identical times say nothing new, so members are not pinged again', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });
        const again = await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });

        assert.equal(sent(h).length, 1, 'the second submission added no announcement');
        const told = again.calls.find(c => c.method === 'followUp');
        assert.match(told.payload.content, /already answered/, 'and the officer is told why it was quiet');
    });

    // The opposite case, and the more dangerous one: members were told 20:00 and
    // the battle is now at 19:00. Staying quiet would leave them an hour late.
    test('a changed hour is announced, even though the form was already answered', async () => {
        const events = swordland();
        const h = createHarness({ guilds: guild(events) });
        await setTimes(h, events, { legion_1_time: '20:00', legion_2_time: '21:30' });
        await setTimes(h, events, { legion_1_time: '19:00', legion_2_time: '21:30' });

        assert.equal(sent(h).length, 2, 'members hear the corrected time');
        assert.match(sent(h)[1].content.embeds[0].toJSON().fields[0].value, /19:00/);
    });

    test('and so are battles that were not running before', async () => {
        const events = sanctuary();
        const h = createHarness({ guilds: guild(events) });
        await sanctuaryTimes(h, events, ['13:00', '14:00']);
        await sanctuaryTimes(h, events, ['13:00', '14:00', '17:00', '19:00']);

        assert.equal(sent(h).length, 2, 'two more battles is genuinely new information');
    });
});
