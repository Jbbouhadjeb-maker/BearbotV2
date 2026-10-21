// The guided setup: one question at a time, in the order things break without it.
//
// A new server was otherwise handed twelve buttons in no order, with nothing
// saying which mattered or when it was finished.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { expandSeedSet } = require('../../src/domain/catalog');
const { groupEvents } = require('../../src/domain/eventGroups');
const { setupSteps } = require('../../src/domain/setup');
const { firesInRange } = require('../../src/domain/schedule');
const { buildPanel } = require('../../src/discord/ui/panel');
const { buildWelcome } = require('../../src/discord/ui/welcome');
const { createHarness } = require('../helpers/routeHarness');
const { onlyCall, lastResponse, toJSON } = require('../helpers/fakeInteraction');

const GID = 'guild-1';
// Sunday 27 September 2026, the evening before rotation week 3 begins.
const SUNDAY = new Date('2026-09-27T18:00:00.000Z');

const fresh = () => ({ [GID]: { channelId: null, mentionRole: null, events: expandSeedSet() } });
const admin = spec => ({ admin: true, guildId: GID, ...spec });
const saved = h => h.ctx.guildConfigs.dump()[GID];

const embedOf = i => toJSON(onlyCall(i).payload.embeds[0]);
const idsOf = payload => toJSON(payload.components).flatMap(r => r.components.map(c => c.custom_id));

describe('what setup asks for', () => {
    test('progress counts every question this server will ever be asked', () => {
        const { setupProgress } = require('../../src/domain/setup');
        const events = expandSeedSet();

        // Stable as things are answered, so "Step 2 of 6" does not become
        // "Step 1 of 5" the moment the first one is done.
        assert.deepEqual(setupProgress({ events }), { outstanding: 7, total: 7, done: 0 });
        assert.deepEqual(setupProgress({ events, channelId: 'c' }), { outstanding: 6, total: 7, done: 1 });
    });

    test('a fresh server has seven things outstanding, in order of what breaks', () => {
        const steps = setupSteps({ events: expandSeedSet() });
        assert.deepEqual(
            steps.map(s => s.kind),
            ['channel', 'rotation', 'startDate', 'time', 'time', 'time', 'time']
        );
    });

    test('each step says what it unlocks', () => {
        const [channel, rotation] = setupSteps({ events: expandSeedSet() });
        assert.match(channel.why, /Nothing is sent anywhere/);
        assert.match(rotation.why, /6 events cannot fire/);
    });

    test('a finished server has nothing outstanding', () => {
        const events = expandSeedSet();
        for (const ev of events) if (ev.timeSource?.match(/bear|viking/)) ev.timeConfirmed = true;

        assert.deepEqual(
            setupSteps({ channelId: 'c', cycleAnchorDate: '2026-09-14', startDate: '2026-09-01', events }),
            []
        );
    });

    // The property that keeps two screens from telling different stories.
    test('every step matches something the panel calls blocked or waiting', () => {
        const config = { channelId: 'c', events: expandSeedSet() };
        const groups = groupEvents(config.events, config);
        const steps = setupSteps(config, SUNDAY);

        const blocked = new Set(groups.map(g => g.blockedBy).filter(Boolean));
        const waiting = groups.reduce((n, g) => n + g.needsTime, 0);

        for (const step of steps.filter(s => s.kind === 'rotation' || s.kind === 'startDate')) {
            assert.ok(blocked.has(step.kind === 'rotation' ? 'rotation week' : 'start date'), step.kind);
        }
        // A subset now rather than an equality: setup defers a time whose event
        // runs in another rotation week. The complement is asserted below — the
        // panel must still be listing it, or deferring would mean losing it.
        assert.ok(steps.filter(s => s.kind === 'time').length <= waiting);
    });
});

// Asking a server that joined in week 3 for its Viking hour — a fortnight away,
// with nothing on screen saying so — read as arbitrary beside two Bear Trap times
// needed in two days. Viking is the only rotation-week event whose time the
// alliance picks, so it is now asked on its own week, by its own form.
describe('a time its week does not need yet', () => {
    const THURSDAY = new Date('2026-10-01T12:00:00.000Z');
    const { anchorForWeek } = require('../../src/lib/time');

    const inWeek = week => ({
        channelId: 'c',
        startDate: '2026-10-01',
        cycleAnchorDate: anchorForWeek(THURSDAY, week),
        events: expandSeedSet()
    });
    // Matched on the group each step belongs to, not the phase label: Viking's
    // phases are called "Tuesday hunt" and "Thursday hunt" now that the two runs
    // have their own times, so the word "Viking" is only in the `why`.
    const timesAsked = config =>
        setupSteps(config, THURSDAY)
            .filter(s => s.kind === 'time')
            .map(s => `${s.title} ${s.why}`);

    test('is not asked for in a week that does not run it', () => {
        const asked = timesAsked(inWeek(3)).join(' | ');
        assert.match(asked, /Bear Trap 1/);
        assert.match(asked, /Bear Trap 2/);
        assert.ok(!/Viking/.test(asked), 'week 3 does not run Viking — its form asks in week 4');
        assert.equal(timesAsked(inWeek(3)).length, 2, 'Bear Trap twice, and nothing else');
    });

    test('and is asked for in a week that does', () => {
        assert.match(timesAsked(inWeek(2)).join(' | '), /Viking/);
    });

    // Deferred, not dropped. Losing it from the panel too would mean a server that
    // skipped setup never hearing about it at all.
    test('but the panel still lists it, whatever week it is', () => {
        const config = inWeek(3);
        const viking = groupEvents(config.events, config).find(g => g.presetKey === 'vikings_vengeance');
        assert.equal(viking.needsTime, 2, 'both hunts still under ⏰ Needs a time');
    });

    test('every time step says when it is first needed', () => {
        for (const title of ['Bear Trap 1', 'Bear Trap 2']) {
            const step = setupSteps(inWeek(3), THURSDAY).find(s => s.title.includes(title));
            assert.match(step.why, /first runs \w+day \d+ \w+/, title);
        }
    });

    // Until the rotation is answered there is no way to know which weeks are in
    // play, so nothing is hidden on the strength of a guess.
    test('an unanswered rotation week asks for everything', () => {
        const asked = timesAsked({ channelId: 'c', startDate: '2026-10-01', events: expandSeedSet() });
        assert.equal(asked.length, 4, 'Bear Trap twice and both Viking hunts');
    });
});

describe('walking through it', () => {
    const start = async () => {
        const h = createHarness({ guilds: fresh(), now: SUNDAY });
        const i = await h.send(admin({ kind: 'command', name: 'setup' }));
        return { h, i };
    };

    test('opens on the first thing that breaks, privately', async () => {
        const { i } = await start();
        const { payload } = onlyCall(i);

        assert.match(embedOf(i).title, /Where should reminders go/);
        assert.match(embedOf(i).description, /Step 1 of 7 · ☐☐☐☐☐☐☐/);
        assert.equal(payload.flags, 64, 'ephemeral — no channel clutter, nothing half-finished left in the open');
    });

    test('answering advances, and saves as it goes', async () => {
        const { h } = await start();
        const i = await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));

        assert.equal(saved(h).channelId, 'general', 'saved even if they abandon it here');
        // The officer questions come straight after the channel, so that by the
        // time any form is posted or any battle time announced, the bot already
        // knows where officer messages belong.
        assert.match(embedOf(i).title, /Do your officers have their own channel/);
    });

    test('and the officer questions can be skipped, reaching the rotation', async () => {
        const { h } = await start();
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));

        const role = await h.send(admin({ kind: 'button', customId: 'stp_skip_officerChannel' }));
        assert.match(embedOf(role).title, /Is there a leaders role/);

        const rotation = await h.send(admin({ kind: 'button', customId: 'stp_skip_leaderRole' }));
        assert.match(embedOf(rotation).title, /Which week of the rotation/);

        assert.equal(saved(h).leaderChannelId ?? null, null, 'skipping sets nothing');
        assert.equal(saved(h).leaderRole ?? null, null);
    });

    test('answering the officer channel still leads to the leaders role', async () => {
        const { h } = await start();
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));
        const i = await h.send(admin({ kind: 'channelSelect', customId: 'stp_officer_channel', values: ['officers'] }));

        assert.equal(saved(h).leaderChannelId, 'officers');
        assert.match(embedOf(i).title, /Is there a leaders role/, 'not straight past it');
    });

    // The panel counts only what genuinely breaks, so a server that skipped the
    // officer questions is never nagged about them.
    test('skipping leaves the panel with nothing to finish', async () => {
        const events = expandSeedSet();
        for (const ev of events) if (ev.timeSource?.match(/bear|viking/)) ev.timeConfirmed = true;
        const config = { channelId: 'c', cycleAnchorDate: '2026-09-14', startDate: '2026-09-01', events };

        assert.deepEqual(setupSteps(config, SUNDAY), [], 'no officer step among what is outstanding');
        assert.ok(!idsOf(buildPanel(config, SUNDAY)).includes('stp_begin'));
    });

    // The rotation step carries the fix for the Sunday off-by-one: it names the
    // seven days it means.
    test('the rotation question names the week it is asking about', async () => {
        const { h } = await start();
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));
        const i = await h.send(admin({ kind: 'button', customId: 'stp_week_1' }));

        assert.match(embedOf(i).title, /Which day does Bear Trap count from/, 'and moves on');
        assert.equal(saved(h).cycleAnchorDate, '2026-09-21', 'this week, Mon 21 Sep, is week 1');
    });

    test('a time is typed, and switches its event on', async () => {
        const h = createHarness({
            guilds: {
                [GID]: {
                    channelId: 'c',
                    cycleAnchorDate: '2026-09-14',
                    startDate: '2026-09-01',
                    events: expandSeedSet()
                }
            },
            now: SUNDAY
        });
        const first = setupSteps(saved(h))[0];

        const opened = await h.send(admin({ kind: 'button', customId: `stp_time_${first.eventId}` }));
        assert.equal(onlyCall(opened).method, 'showModal');

        const i = await h.send(
            admin({ kind: 'modal', customId: `stp_timeset_${first.eventId}`, fields: { time: '20:00' } })
        );

        const ev = saved(h).events.find(e => e.id === first.eventId);
        assert.deepEqual([ev.time, ev.timeConfirmed, ev.enabled], ['20:00', true, true]);
        assert.match(embedOf(i).description, /Step 5 of 7/, 'and the next time is asked for');
    });

    test('a nonsense time is rejected without advancing', async () => {
        const { h } = await start();
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));
        await h.send(admin({ kind: 'button', customId: 'stp_week_1' }));
        await h.send(admin({ kind: 'button', customId: 'stp_start_today' }));

        // Pinned to the harness clock, not the real one: what is outstanding depends
        // on the rotation week and on which forms are overdue today.
        const before = setupSteps(saved(h), SUNDAY);
        const i = await h.send(
            admin({ kind: 'modal', customId: `stp_timeset_${before[0].eventId}`, fields: { time: 'evening' } })
        );

        assert.match(onlyCall(i).payload.content, /`evening` is not a time/);
        // Week 1 on a Sunday: Bear Trap twice — Viking runs weeks 2 and 4, so its
        // times are deferred — plus Swordland's form, overdue since Wednesday with
        // its battles today. Unchanged, because nothing was accepted.
        assert.deepEqual(
            setupSteps(saved(h), SUNDAY).map(step => step.kind),
            ['time', 'time', 'form']
        );
        assert.deepEqual(
            before.map(step => step.key),
            setupSteps(saved(h), SUNDAY).map(step => step.key)
        );
    });

    test('resuming picks up where it stopped, not at the beginning', async () => {
        const { h } = await start();
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));

        const again = await h.send(admin({ kind: 'command', name: 'setup' }));
        assert.match(embedOf(again).title, /Which week of the rotation/);
        // The total is derived from how many questions this server will ever be
        // asked, so resuming shows a true position rather than restarting at 1.
        assert.match(embedOf(again).description, /Step 2 of 7 · ☑☐☐☐☐☐☐/);
    });

    test('finishing says so, and what happens next', async () => {
        const events = expandSeedSet();
        for (const ev of events) if (ev.timeSource?.match(/bear|viking/)) ev.timeConfirmed = true;
        const h = createHarness({
            guilds: { [GID]: { channelId: 'c', cycleAnchorDate: '2026-09-14', startDate: '2026-09-01', events } },
            now: SUNDAY
        });

        const i = await h.send(admin({ kind: 'command', name: 'setup' }));
        assert.match(embedOf(i).title, /Setup complete/);
        assert.match(embedOf(i).description, /01:00, 08:00, 14:00 UTC/, 'when the summary arrives');
        assert.match(embedOf(i).fields.at(-1).name, /Optional/, 'the rest is offered, not demanded');
    });

    // A mid-week server used to be handed a "3 forms are waiting" note on the finish
    // screen and left to find them in another channel. They are steps now, so the
    // flow asks for them — and setup cannot report itself complete while one is open,
    // which is why that note was removed rather than reworded.
    test('an overdue form is a step, not a note on the finish screen', async () => {
        const events = expandSeedSet();
        for (const ev of events) if (ev.timeSource?.match(/bear|viking/)) ev.timeConfirmed = true;

        // Thursday of a week 3: Swordland's and Tri-Alliance's Wednesday forms are
        // overdue, and Sanctuary's went out this morning.
        const h = createHarness({
            guilds: {
                [GID]: {
                    channelId: 'c',
                    leaderChannelId: 'officers',
                    leaderRole: 'officers',
                    cycleAnchorDate: '2026-09-14',
                    startDate: '2026-09-01',
                    events
                }
            },
            now: new Date('2026-10-01T12:00:00.000Z')
        });

        const i = await h.send(admin({ kind: 'command', name: 'setup' }));

        assert.doesNotMatch(embedOf(i).title, /Setup complete/, 'not finished while a battle has no time');
        assert.match(embedOf(i).title, /Set the legion times/);
        assert.match(embedOf(i).description, /due Wednesday 30 September/, 'and says why it is being asked now');
        assert.deepEqual(idsOf(onlyCall(i).payload).length, 1, 'one button, which opens the form');
    });

    test('a server with no forms outstanding is not told about any', async () => {
        const events = expandSeedSet();
        for (const ev of events) ev.timeConfirmed = true;
        const h = createHarness({
            guilds: { [GID]: { channelId: 'c', cycleAnchorDate: '2026-09-14', startDate: '2026-09-01', events } },
            now: SUNDAY
        });

        const i = await h.send(admin({ kind: 'command', name: 'setup' }));
        assert.ok(!embedOf(i).fields.some(f => f.name.includes('waiting')));
    });

    // Posting the owed forms before the panel refresh is what makes the finish
    // screen's claim true rather than aspirational.
    test('answering anything asks the scheduler for the forms it owes, before the panel refresh', async () => {
        const h = createHarness({ guilds: fresh(), now: SUNDAY });

        // One shared log, because the ordering between two different collaborators
        // is the property — and their own call lists cannot show it.
        const order = [];
        h.ctx.scheduler.catchUpPrompts = async () => void order.push('catchUpPrompts');
        const refresh = h.ctx.panels.refresh;
        h.ctx.panels.refresh = async (...args) => {
            order.push('refresh');
            return refresh(...args);
        };

        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));
        assert.deepEqual(order, ['catchUpPrompts', 'refresh']);
    });
});

// A server's setup survives the bot being removed and re-added, which is what you
// want after an accidental kick — but it left no way back to a clean server short
// of editing the database.
describe('starting over', () => {
    const configured = () => ({
        [GID]: {
            channelId: 'c',
            mentionRole: 'r',
            leaderChannelId: 'lc',
            leaderRole: 'lr',
            cycleAnchorDate: '2026-09-14',
            startDate: '2026-09-01',
            events: expandSeedSet().map(ev => ({ ...ev, timeConfirmed: true, enabled: true }))
        }
    });
    const start = () => createHarness({ guilds: configured(), now: SUNDAY });

    test('asks first, and says what survives it', async () => {
        const h = start();
        const i = await h.send(admin({ kind: 'button', customId: 'cfg_reset' }));
        const embed = embedOf(i);

        assert.match(embed.title, /Reset this server\?/);
        assert.match(embed.fields[1].value, /player accounts/, 'the fear that stops people pressing it');
        assert.match(embed.fields[1].value, /Gift codes/);
        assert.deepEqual(idsOf(onlyCall(i).payload), ['cfg_reset_yes', 'cfg_reset_no']);
        assert.equal(onlyCall(i).payload.flags, 64);
    });

    test('cancelling changes nothing at all', async () => {
        const h = start();
        const before = structuredClone(saved(h));
        await h.send(admin({ kind: 'button', customId: 'cfg_reset' }));
        const i = await h.send(admin({ kind: 'button', customId: 'cfg_reset_no' }));

        assert.match(onlyCall(i).payload.content, /Nothing changed/);
        assert.deepEqual(saved(h), before);
    });

    test('confirming clears every answer and reseeds dormant', async () => {
        const h = start();
        await h.send(admin({ kind: 'button', customId: 'cfg_reset_yes' }));
        const after = saved(h);

        // Asserted as "not set" rather than as null: `resetConfig` leaves the keys
        // off entirely, which the repo's `??` defaults turn into nulls on save. The
        // in-memory store keeps the object verbatim, so it reports undefined — the
        // SQLite round-trip is pinned in db.test.js instead.
        for (const field of ['channelId', 'cycleAnchorDate', 'startDate', 'mentionRole', 'leaderChannelId']) {
            assert.ok(!after[field], `${field} is still set to ${after[field]}`);
        }
        assert.equal(after.events.length, expandSeedSet().length, 'the standard events are back');
        assert.ok(
            after.events.every(
                ev => ev.notify === 'digest' || ev.notify === 'prompt' || !ev.enabled || ev.timeConfirmed
            ),
            'nothing is armed at a time nobody chose'
        );
    });

    // The question you asked: does a reset put them back at the beginning?
    test('and drops straight into the first question', async () => {
        const h = start();
        const i = await h.send(admin({ kind: 'button', customId: 'cfg_reset_yes' }));

        assert.match(embedOf(i).title, /Where should reminders go/);
        assert.match(embedOf(i).description, /Step 1 of 7 · ☐☐☐☐☐☐☐/);
        assert.equal(setupSteps(saved(h)).length, 7, 'every question is asked again');
    });

    // The old panel describes a server that no longer exists, and refreshing it
    // would edit a message about settings that have just been cleared.
    test('the old panel is forgotten rather than refreshed', async () => {
        const h = start();
        await h.send(admin({ kind: 'button', customId: 'cfg_reset_yes' }));

        const methods = h.ctx.panels.calls.map(c => c.method);
        assert.ok(methods.includes('forget'));
        assert.ok(methods.indexOf('forget') < methods.lastIndexOf('refresh'), 'forgotten before the save refreshes');
    });
});

// The reported case: a server added on a Friday was never asked for the Swordland
// or Tri-Alliance battle times, because those are per-occurrence and normally come
// from a form on registration day — which was Wednesday. Setup said "complete"
// while five battles that week stayed silent.
describe('a server that starts mid-week', () => {
    const FRIDAY = new Date('2026-10-02T12:00:00.000Z');
    const fridayHarness = () =>
        createHarness({ guilds: { [GID]: { channelId: null, events: expandSeedSet() } }, now: FRIDAY });

    // The form steps defer and the rest do not, which is not what this walk is about.
    const titleOf = i => toJSON(lastResponse(i).payload.embeds[0]).title;

    // Answers whatever is outstanding until the flow finishes, through the real
    // routes — the point being that the flow itself reaches everything.
    async function walkToTheEnd(h, { legion = '20:00', bear = '11:00' } = {}) {
        let last;
        for (let guard = 0; guard < 20; guard++) {
            const config = saved(h);
            const [step] = setupSteps(config, FRIDAY);
            if (!step) break;

            if (step.kind === 'time') {
                last = await h.send(
                    admin({ kind: 'modal', customId: `stp_timeset_${step.eventId}`, fields: { time: bear } })
                );
                continue;
            }

            const prompt = config.events.find(ev => ev.id === step.eventId);
            const variable = prompt.presetKey === 'sanctuary_battle';
            if (variable) await h.send(admin({ kind: 'button', customId: `stp:form:${prompt.id}:count:1` }));

            const keys = variable ? prompt.collects.slice(0, 1) : prompt.collects;
            last = await h.send(
                admin({
                    kind: 'modal',
                    customId: `stp:form:${prompt.id}:set:${keys.length}:1`,
                    fields: Object.fromEntries(keys.map(key => [key, legion]))
                })
            );
        }
        return last;
    }

    test('is asked for the battle times a form already missed', async () => {
        const h = fridayHarness();
        await h.send(admin({ kind: 'command', name: 'setup' }));
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));
        await h.send(admin({ kind: 'button', customId: 'stp_skip_officerChannel' }));
        await h.send(admin({ kind: 'button', customId: 'stp_skip_leaderRole' }));
        await h.send(admin({ kind: 'button', customId: 'stp_week_3' }));
        await h.send(admin({ kind: 'button', customId: 'stp_start_today' }));

        const asked = setupSteps(saved(h), FRIDAY);
        assert.deepEqual(
            asked.map(step => step.kind),
            ['time', 'time', 'form', 'form', 'form'],
            'two Bear Trap times, and the three forms whose day has gone'
        );
    });

    test('and the weekend battles then fire at what was entered', async () => {
        const h = fridayHarness();
        await h.send(admin({ kind: 'command', name: 'setup' }));
        await h.send(admin({ kind: 'channelSelect', customId: 'stp_channel', values: ['general'] }));
        await h.send(admin({ kind: 'button', customId: 'stp_skip_officerChannel' }));
        await h.send(admin({ kind: 'button', customId: 'stp_skip_leaderRole' }));
        await h.send(admin({ kind: 'button', customId: 'stp_week_3' }));
        await h.send(admin({ kind: 'button', customId: 'stp_start_today' }));

        const last = await walkToTheEnd(h, { legion: '20:00' });
        assert.match(titleOf(last), /Setup complete/);

        // On the fire instants, not the rows: the claim is that the battles happen,
        // and a confirmed row that never fires would satisfy anything weaker.
        const config = saved(h);
        const battles = config.events.filter(ev => ev.timeSource?.startsWith('legion_'));
        assert.equal(battles.length, 4);

        for (const ev of battles) {
            const [at] = firesInRange(ev, config, new Date('2026-10-03'), new Date('2026-10-05'));
            assert.ok(at, `${ev.name} never fires`);
            assert.equal(at.toISOString().slice(11, 16), '19:50', '20:00 less the 10-minute lead');
        }

        // Saturday for Tri-Alliance, Sunday for Swordland — the catalog's own days,
        // which answering through setup must not disturb.
        const dayOf = preset =>
            firesInRange(
                battles.find(ev => ev.presetKey === preset),
                config,
                new Date('2026-10-03'),
                new Date('2026-10-05')
            )[0].getUTCDay();
        assert.equal(dayOf('tri_alliance_clash'), 6, 'Saturday');
        assert.equal(dayOf('swordland_showdown'), 0, 'Sunday');
    });
});

describe('getting into it', () => {
    test('the welcome offers a button, not just instructions', () => {
        const payload = buildWelcome({ events: expandSeedSet() });
        assert.deepEqual(idsOf(payload), ['stp_begin']);
    });

    test('the panel offers to finish it, and counts what is left', () => {
        const payload = buildPanel({ channelId: null, events: expandSeedSet() }, SUNDAY);
        const button = toJSON(payload.components)[0].components[0];

        assert.equal(button.custom_id, 'stp_begin');
        assert.match(button.label, /Finish setup — 7 left/);
    });

    // It must not nag a server that has finished.
    test('and says nothing once there is nothing outstanding', () => {
        const events = expandSeedSet();
        for (const ev of events) if (ev.timeSource?.match(/bear|viking/)) ev.timeConfirmed = true;
        const payload = buildPanel(
            { channelId: 'c', cycleAnchorDate: '2026-09-14', startDate: '2026-09-01', events },
            SUNDAY
        );

        assert.ok(!idsOf(payload).includes('stp_begin'));
    });
});
