const { afterEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { silentLogger } = require('../../src/lib/logger');
const { createReminderScheduler } = require('../../src/scheduler/reminderScheduler');
const { createReminderFiresRepo } = require('../../src/storage/repos/reminderFires');
const { createMemoryGuildConfigStore } = require('../helpers/fakeContext');
const { openTestDb } = require('../helpers/testDb');

const GID = 'guild-1';
const DAY = 24 * 60 * 60 * 1000;

function event(props) {
    // Mirrors what the repository does on save: a lead someone chose becomes the
    // per-event override. Without this a fixture describes a row the database
    // could never hold.
    const lead = props?.leadOverride ?? props?.lead ?? 0;
    return {
        leadOverride: lead,
        id: 'e',
        name: 'Event',
        emoji: '🐻',
        type: 'daily',
        time: '12:00',
        lead: 0,
        intervalHours: 48,
        days: [],
        date: null,
        message: null,
        enabled: true,
        ...props
    };
}

const utcDateIn = days => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

function fakeClient() {
    const sent = [];
    return {
        sent,
        channels: {
            fetch: async id => ({ name: `chan-${id}`, send: async content => sent.push({ channelId: id, content }) })
        }
    };
}

function collectingOps() {
    const messages = [];
    return {
        messages,
        enabled: true,
        info: t => messages.push(['info', t]),
        warn: t => messages.push(['warn', t]),
        error: t => messages.push(['error', t]),
        flush: async () => {},
        pendingCount: () => 0
    };
}

let scheduler;
afterEach(() => scheduler?.stop());

// `now` is controllable so tests can move time without waiting for it.
function setup(config, { now = new Date('2026-09-15T11:00:00.000Z'), withStore = true, onGuildChanged } = {}) {
    const client = fakeClient();
    const store = createMemoryGuildConfigStore({ [GID]: config });
    const ops = collectingOps();
    const fires = withStore ? createReminderFiresRepo(openTestDb()) : null;
    const clockRef = { now };
    const changed = [];

    scheduler = createReminderScheduler({
        client,
        store,
        logger: silentLogger,
        fires,
        ops,
        clock: () => clockRef.now,
        onGuildChanged: onGuildChanged ?? (async (guildId, cfg) => changed.push({ guildId, cfg }))
    });
    scheduler.schedule(GID, config);

    return { client, store, ops, fires, changed, at: t => (clockRef.now = new Date(t)) };
}

const guild = (events, props = {}) => ({
    startDate: '2026-01-01',
    channelId: 'channel-1',
    mentionRole: null,
    timezone: 'UTC',
    events,
    ...props
});

describe('reminder scheduler — tracking', () => {
    test('tracks nothing without a channel', () => {
        setup(guild([event({})], { channelId: null }));
        assert.deepEqual(scheduler.jobsFor(GID), []);
    });

    test('ignores a missing config', () => {
        setup(guild([event({})]));
        scheduler.schedule('other', null);
        assert.deepEqual(scheduler.jobsFor('other'), []);
    });

    test('counts only events that could actually fire', () => {
        setup(
            guild([
                event({ id: 'ok' }),
                event({ id: 'disabled', enabled: false }),
                event({ id: 'bad-time', time: '25:00' }),
                event({ id: 'weekly-no-days', type: 'weekly', days: [] }),
                event({ id: 'past-once', type: 'once', date: '2020-01-01' })
            ])
        );
        assert.deepEqual(
            scheduler.jobsFor(GID).map(j => j.ev.id),
            ['ok']
        );
    });

    test('interval events need a start date', () => {
        setup(guild([event({ type: 'interval' })], { startDate: null }));
        assert.deepEqual(scheduler.jobsFor(GID), []);
    });

    test('clear and clearAll stop tracking', () => {
        setup(guild([event({})]));
        assert.equal(scheduler.jobsFor(GID).length, 1);
        scheduler.clear(GID);
        assert.equal(scheduler.jobsFor(GID).length, 0);
        scheduler.schedule(GID, guild([event({})]));
        scheduler.clearAll();
        assert.equal(scheduler.jobsFor(GID).length, 0);
    });
});

describe('reminder scheduler — ticking', () => {
    test('sends a reminder that came due since the last tick', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 10 })]));
        await scheduler.tick(); // establishes the baseline at 11:00

        h.at('2026-09-15T11:51:00.000Z'); // 11:50 fire is now in the past
        await scheduler.tick();

        assert.equal(h.client.sent.length, 1);
        assert.match(h.client.sent[0].content, /Event in 10 minutes/);
        assert.equal(h.client.sent[0].channelId, 'channel-1');
    });

    test('does not send the same fire twice', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 10 })]));
        await scheduler.tick();
        h.at('2026-09-15T11:51:00.000Z');
        await scheduler.tick();
        await scheduler.tick(); // same instant, nothing new is due
        assert.equal(h.client.sent.length, 1);
    });

    test('a fresh scheduler will not resend what the record shows as sent', async () => {
        const db = openTestDb();
        const fires = createReminderFiresRepo(db);
        const config = guild([event({ time: '12:00', lead: 0 })]);
        const client = fakeClient();
        const clockRef = { now: new Date('2026-09-15T11:59:00.000Z') };

        const make = () =>
            createReminderScheduler({
                client,
                store: createMemoryGuildConfigStore({ [GID]: config }),
                logger: silentLogger,
                fires,
                clock: () => clockRef.now
            });

        scheduler = make();
        scheduler.schedule(GID, config);
        await scheduler.tick();
        clockRef.now = new Date('2026-09-15T12:00:30.000Z');
        await scheduler.tick();
        assert.equal(client.sent.length, 1, 'first scheduler sends it');

        // A restart: new scheduler, same records, same window.
        scheduler = make();
        scheduler.schedule(GID, config);
        clockRef.now = new Date('2026-09-15T11:59:00.000Z');
        await scheduler.tick();
        clockRef.now = new Date('2026-09-15T12:00:30.000Z');
        await scheduler.tick();
        assert.equal(client.sent.length, 1, 'the record prevents a duplicate');
    });

    test('a failed send is reported, not thrown', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 0 })]));
        h.client.channels.fetch = async () => {
            throw new Error('channel gone');
        };
        await scheduler.tick();
        h.at('2026-09-15T12:00:30.000Z');
        await assert.doesNotReject(() => scheduler.tick());
        assert.ok(h.ops.messages.some(([lvl, text]) => lvl === 'error' && /channel gone/.test(text)));
    });

    // The row is claimed BEFORE the send, which is what stops a crash mid-batch
    // repeating a ping. It was claimed as 'sent', so a send that then threw was
    // filed as a delivery — the record said the reminder went out when nobody got
    // it, which is the one thing an audit trail must not do.
    describe('a send that fails', () => {
        const failing = () => {
            const h = setup(guild([event({ id: 'e', time: '12:00', lead: 0 })]));
            h.client.channels.fetch = async () => {
                throw new Error('channel gone');
            };
            return h;
        };
        const DUE = new Date('2026-09-15T12:00:00.000Z');

        test('is recorded as failed, not as sent', async () => {
            const h = failing();
            await scheduler.tick();
            h.at('2026-09-15T12:00:30.000Z');
            await scheduler.tick();

            assert.equal(await h.fires.statusOf('e', DUE), 'failed');
        });

        // The other half, and it matters as much: "fixing" this by claiming after
        // the send would satisfy the assertion above and reintroduce duplicates.
        test('but stays claimed, so it is never retried', async () => {
            const h = failing();
            await scheduler.tick();
            h.at('2026-09-15T12:00:30.000Z');
            await scheduler.tick();

            // The channel comes back, and the past reminder must still not fire:
            // a reminder that arrives late lies about its timing.
            h.client.channels.fetch = async id => ({
                name: `chan-${id}`,
                send: async content => h.client.sent.push({ channelId: id, content })
            });
            h.at('2026-09-15T12:01:00.000Z');
            await scheduler.tick();

            assert.equal(h.client.sent.length, 0, 'the claim still holds');
            assert.equal(await h.fires.statusOf('e', DUE), 'failed');
        });
    });

    test('a one-time event removes itself after firing', async () => {
        const date = utcDateIn(0);
        const h = setup(guild([event({ id: 'once-1', type: 'once', date, time: '23:59', lead: 0 })]), {
            now: new Date(`${date}T23:58:00.000Z`)
        });
        await scheduler.tick();
        h.at(`${date}T23:59:30.000Z`);
        await scheduler.tick();

        assert.equal(h.client.sent.length, 1);
        assert.deepEqual(h.store.dump()[GID].events, []);
        assert.equal(h.changed.length, 1, 'the panel is refreshed');
    });

    test('sends for several guilds in one tick', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 0 })]));
        for (let i = 2; i <= 12; i++) {
            scheduler.schedule(
                `guild-${i}`,
                guild([event({ id: `e${i}`, time: '12:00', lead: 0 })], {
                    channelId: `channel-${i}`
                })
            );
        }
        await scheduler.tick();
        h.at('2026-09-15T12:00:30.000Z');
        await scheduler.tick();

        assert.equal(h.client.sent.length, 12, 'every guild is served');
        assert.equal(new Set(h.client.sent.map(s => s.channelId)).size, 12);
    });
});

// The defects this phase exists to fix, asserted directly.
describe('reminder scheduler — the Phase 3 defects', () => {
    test('a stalled fire does not shift the ones after it', async () => {
        // Hourly from midnight: fires land on the hour, forever.
        const config = guild([event({ id: 'hourly', type: 'interval', intervalHours: 1, time: '00:00', lead: 0 })], {
            startDate: '2026-09-15'
        });
        const h = setup(config, { now: new Date('2026-09-15T11:59:00.000Z') });
        await scheduler.tick();

        // The process stalls: it wakes 10 minutes after the 12:00 fire was due.
        h.at('2026-09-15T12:10:00.000Z');
        await scheduler.tick();
        // And again, late, after the 13:00 one.
        h.at('2026-09-15T13:07:00.000Z');
        await scheduler.tick();

        // The old scheduler rescheduled from Date.now(), so these would have
        // become 12:10 and 13:17. Anchored, they stay on the hour.
        assert.equal(await h.fires.statusOf('hourly', new Date('2026-09-15T12:00:00.000Z')), 'sent');
        assert.equal(await h.fires.statusOf('hourly', new Date('2026-09-15T13:00:00.000Z')), 'sent');
        assert.equal(h.client.sent.length, 2);
    });

    test('a shared 12:00 across 100 guilds is spread, not fired at once', async () => {
        const client = fakeClient();
        let inFlight = 0;
        let peak = 0;
        client.channels.fetch = async id => ({
            name: `chan-${id}`,
            send: async content => {
                inFlight += 1;
                peak = Math.max(peak, inFlight);
                await new Promise(resolve => setImmediate(resolve)); // a real send awaits the API
                client.sent.push({ channelId: id, content });
                inFlight -= 1;
            }
        });

        const clockRef = { now: new Date('2026-09-15T11:59:00.000Z') };
        const CONCURRENCY = 5;
        scheduler = createReminderScheduler({
            client,
            store: createMemoryGuildConfigStore({}),
            logger: silentLogger,
            fires: createReminderFiresRepo(openTestDb()),
            clock: () => clockRef.now,
            concurrency: CONCURRENCY
        });

        for (let i = 0; i < 100; i++) {
            scheduler.schedule(
                `guild-${i}`,
                guild([event({ id: `e${i}`, time: '12:00', lead: 0 })], { channelId: `channel-${i}` })
            );
        }

        await scheduler.tick();
        clockRef.now = new Date('2026-09-15T12:00:20.000Z');
        await scheduler.tick();

        assert.equal(client.sent.length, 100, 'every guild is still served');
        assert.ok(peak <= CONCURRENCY, `at most ${CONCURRENCY} sends in flight, saw ${peak}`);
    });

    test('a reminder is delivered within one tick of its instant', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 0 })]), { now: new Date('2026-09-15T11:59:45.000Z') });
        await scheduler.tick();

        h.at('2026-09-15T12:00:15.000Z'); // one 30s tick later
        await scheduler.tick();

        assert.equal(h.client.sent.length, 1);
        assert.equal(await h.fires.statusOf('e', new Date('2026-09-15T12:00:00.000Z')), 'sent');
    });
});

describe('reminder scheduler — startup', () => {
    test('reports what was missed while down, and does not send it', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 0 })]), { now: new Date('2026-09-15T18:00:00.000Z') });

        const reported = await scheduler.reportMissed();

        assert.equal(reported, 1, 'the 12:00 fire was missed');
        assert.equal(h.client.sent.length, 0, 'missed reminders are never re-sent');
        assert.ok(h.ops.messages.some(([lvl, text]) => lvl === 'warn' && /came due while the bot was down/.test(text)));
    });

    test('a missed fire is only reported once, however often it restarts', async () => {
        const h = setup(guild([event({ time: '12:00', lead: 0 })]), { now: new Date('2026-09-15T18:00:00.000Z') });
        assert.equal(await scheduler.reportMissed(), 1);
        assert.equal(await scheduler.reportMissed(), 0, 'the record suppresses the repeat');
        assert.equal(h.client.sent.length, 0);
    });

    test('a one-time event whose date has passed is removed', async () => {
        const h = setup(guild([event({ id: 'stale', type: 'once', date: '2020-01-01', time: '12:00' })]));

        const removed = await scheduler.removeStaleOneTimes();

        assert.equal(removed, 1);
        assert.deepEqual(h.store.dump()[GID].events, []);
        assert.ok(h.ops.messages.some(([lvl, text]) => lvl === 'warn' && /date had passed/.test(text)));
    });

    test('start prunes records past the retention window', async () => {
        const h = setup(guild([event({})]));
        const ancient = new Date('2020-01-01T00:00:00.000Z');
        const recent = new Date('2026-09-15T09:00:00.000Z');
        await h.fires.claim('old-event', ancient, 'sent');
        await h.fires.claim('recent-event', recent, 'sent');

        await scheduler.start();
        scheduler.stop();

        assert.equal(await h.fires.statusOf('old-event', ancient), null, 'the ancient record is pruned');
        assert.equal(await h.fires.statusOf('recent-event', recent), 'sent', 'recent records are kept');
    });
});

describe('reminder scheduler — the digest', () => {
    const { expandSeedSet } = require('../../src/domain/catalog');

    // Monday 7 September 2026 is rotation week 1, so Swordland is in its voting
    // days and there is something for a digest to say.
    const MONDAY = '2026-09-07T07:59:30.000Z';

    const seededGuild = (props = {}) =>
        guild(expandSeedSet(), {
            startDate: '2026-09-01',
            cycleAnchorDate: '2026-09-07',
            digestTimes: ['08:00'],
            ...props
        });

    // The first tick only establishes a baseline — nothing can be "since the
    // last tick" when there has not been one.
    async function started(config, now) {
        const h = setup(config, { now: new Date(now) });
        await scheduler.tick();
        return h;
    }

    async function tickAcross(h, to) {
        h.at(to);
        await scheduler.tick();
    }

    test('sends at the configured time, to the reminder channel', async () => {
        const h = await started(seededGuild(), MONDAY);
        await tickAcross(h, '2026-09-07T08:00:30.000Z');

        assert.equal(h.client.sent.length, 1);
        assert.equal(h.client.sent[0].channelId, 'channel-1');
        const embed = h.client.sent[0].content.embeds[0].toJSON();
        assert.equal(embed.title, '📅 Today in the alliance');
        assert.match(embed.fields[0].value, /Swordland Showdown — Voting/);
    });

    test('does not send again on the next tick', async () => {
        const h = await started(seededGuild(), MONDAY);
        await tickAcross(h, '2026-09-07T08:00:30.000Z');
        await tickAcross(h, '2026-09-07T08:01:00.000Z');
        assert.equal(h.client.sent.length, 1, 'the claim is what stops a second copy');
    });

    test('sends nothing at a time that is not a digest time', async () => {
        const h = await started(seededGuild(), '2026-09-07T09:59:30.000Z');
        await tickAcross(h, '2026-09-07T10:00:30.000Z');
        assert.equal(h.client.sent.length, 0);
    });

    test('says nothing on a day with nothing to say', async () => {
        // Swordland alone, which runs in weeks 1 and 3 — so a week-2 Monday is
        // genuinely empty. The full seed set has no quiet day: Alliance
        // Championship's phases between them cover Monday to Sunday.
        const swordlandOnly = expandSeedSet().filter(ev => ev.presetKey === 'swordland_showdown');
        const h = await started(
            guild(swordlandOnly, {
                startDate: '2026-09-01',
                cycleAnchorDate: '2026-09-07',
                digestTimes: ['08:00']
            }),
            '2026-09-14T07:59:30.000Z'
        );
        await tickAcross(h, '2026-09-14T08:00:30.000Z');
        assert.equal(h.client.sent.length, 0, 'an empty digest is not sent');

        // And it is recorded as what it was. The row is claimed before the digest
        // is built, so deliberate silence used to be filed as a delivery — the same
        // defect as a failed send, in the other direction.
        assert.equal(await h.fires.statusOf('digest:everyone', new Date('2026-09-14T08:00:00.000Z')), 'skipped');
    });

    test('a digest that throws is recorded as failed, and not retried', async () => {
        const h = await started(seededGuild(), MONDAY);
        h.client.channels.fetch = async () => {
            throw new Error('channel gone');
        };
        await tickAcross(h, '2026-09-07T08:00:30.000Z');

        const when = new Date('2026-09-07T08:00:00.000Z');
        assert.equal(await h.fires.statusOf('digest:everyone', when), 'failed');
        assert.ok(h.ops.messages.some(([lvl, text]) => lvl === 'error' && /channel gone/.test(text)));

        await tickAcross(h, '2026-09-07T08:01:00.000Z');
        assert.equal(h.client.sent.length, 0, 'still claimed — a summary of a past moment is not re-sent');
    });

    test('digest_enabled = false turns it off entirely', async () => {
        const h = await started(seededGuild({ digestEnabled: false }), MONDAY);
        await tickAcross(h, '2026-09-07T08:00:30.000Z');
        assert.equal(h.client.sent.length, 0);
    });

    // One ping a day, on the summary that lands before the day's first event.
    // The rest post quietly and stay readable in the channel.
    test("only one of the day's summaries carries a mention", async () => {
        const h = await started(seededGuild({ digestTimes: ['01:00', '08:00', '14:00'] }), '2026-09-07T00:59:30.000Z');

        for (const t of ['01:00', '08:00', '14:00']) {
            await tickAcross(h, `2026-09-07T${t.replace(':', ':')}:30.000Z`);
        }

        const mentions = h.client.sent.map(s => s.content.content);
        assert.equal(h.client.sent.length, 3, 'all three summaries posted');
        assert.equal(mentions.filter(Boolean).length, 1, `exactly one pinged, got ${JSON.stringify(mentions)}`);
        assert.ok(mentions[0], 'and it is the first — nothing is timed before 01:00 that day');
    });

    test('several digest times each fire once', async () => {
        const h = await started(seededGuild({ digestTimes: ['08:00', '14:00'] }), MONDAY);
        await tickAcross(h, '2026-09-07T08:00:30.000Z');
        assert.equal(h.client.sent.length, 1);

        await tickAcross(h, '2026-09-07T14:00:30.000Z');
        assert.equal(h.client.sent.length, 2);
    });

    describe('officers', () => {
        // Wednesday: the Championship leader operation runs, which is a leaders-only
        // WINDOW — Sanctuary's registration is a timed reminder now, not a digest
        // entry, so it is not what a digest test should lean on.
        const WEDNESDAY = '2026-09-09T07:59:30.000Z';

        test('with an officer channel, they get their own', async () => {
            const h = await started(seededGuild({ leaderChannelId: 'officers' }), WEDNESDAY);
            await tickAcross(h, '2026-09-09T08:00:30.000Z');

            const channels = h.client.sent.map(s => s.channelId).sort();
            assert.deepEqual(channels, ['channel-1', 'officers']);

            const officer = h.client.sent.find(s => s.channelId === 'officers').content.embeds[0].toJSON();
            assert.match(officer.fields[0].value, /Leader operation/);
        });

        test('without one, their work rides along in the member digest', async () => {
            const h = await started(seededGuild(), WEDNESDAY);
            await tickAcross(h, '2026-09-09T08:00:30.000Z');

            assert.equal(h.client.sent.length, 1);
            const fields = h.client.sent[0].content.embeds[0].toJSON().fields;
            assert.ok(
                fields.some(f => f.name === '🎖️ For leaders'),
                'officer work is marked rather than dropped'
            );
        });

        // The officer channel and both roles are optional and can now be CLEARED
        // again, so every one of them being null is a state a server can reach by
        // pressing buttons rather than only on day one. Nothing may need a guard.
        test('with every optional setting cleared, officer work still goes out and still pings', async () => {
            const h = await started(
                seededGuild({ leaderChannelId: null, leaderRole: null, mentionRole: null }),
                WEDNESDAY
            );
            await tickAcross(h, '2026-09-09T08:00:30.000Z');

            assert.equal(h.client.sent.length, 1, 'one digest, in the reminder channel');
            assert.equal(h.client.sent[0].channelId, 'channel-1');
            assert.equal(h.client.sent[0].content.content, '@everyone', 'and it pings, rather than mentioning nobody');
            assert.ok(h.client.sent[0].content.embeds[0].toJSON().fields.some(f => f.name === '🎖️ For leaders'));
        });
    });

    test('a window never produces a reminder of its own', async () => {
        // Across the whole voting day, at every tick a reminder could fire on.
        const h = await started(seededGuild({ digestTimes: [] }), '2026-09-07T00:00:00.000Z');
        for (let hour = 1; hour <= 23; hour++) {
            await tickAcross(h, `2026-09-07T${String(hour).padStart(2, '0')}:00:30.000Z`);
        }
        assert.equal(h.client.sent.length, 0, 'voting is a window; it has no instant to fire at');
    });
});

// A server set up partway through a rotation week has already missed that week's
// forms: they came due while it had no channel, so `dueBetween` skipped the guild
// and nothing was sent. Six battles then fired with no time, and nothing could
// supply one — the officer digest said "waiting on a time" every morning with
// nothing on screen to answer, and the next form was up to four weeks out.
describe('reminder scheduler — a form that was missed', () => {
    const { expandSeedSet } = require('../../src/domain/catalog');
    const { anchorForWeek } = require('../../src/lib/time');

    // Thursday 1 October 2026, set up as rotation week 3 — the reported case.
    const THURSDAY = new Date('2026-10-01T12:00:00.000Z');

    // Setup FINISHED, which the catch-up now requires: nothing is posted while the
    // guided flow still has steps outstanding, because a half-set-up server has no
    // officer channel yet and the forms would land in the general channel.
    //
    // So the setup-scope times are answered here. The per-occurrence ones are left
    // open on purpose — they are what these tests are about.
    const setUpFully = (events = expandSeedSet()) => {
        for (const ev of events) {
            if (ev.timeSource?.match(/bear|viking/)) Object.assign(ev, { timeConfirmed: true, enabled: true });
        }
        return events;
    };

    const week3 = (events = setUpFully()) =>
        guild(events, { startDate: '2026-10-01', cycleAnchorDate: anchorForWeek(THURSDAY, 3) });

    const started = (config = week3(), now = THURSDAY) => setup(config, { now });
    const formsSent = h => h.client.sent.filter(s => s.content?.embeds).map(s => s.content.embeds[0].toJSON().title);

    test('posts the forms that came due before the server was configured', async () => {
        const h = started();
        assert.equal(await scheduler.catchUpPrompts(GID), 3);

        const titles = formsSent(h).join(' | ');
        assert.match(titles, /Swordland/);
        assert.match(titles, /Tri-Alliance/);
        assert.match(titles, /Sanctuary/);
    });

    test('and does not post them again, however often it runs', async () => {
        const h = started();
        await scheduler.catchUpPrompts(GID);
        assert.equal(await scheduler.catchUpPrompts(GID), 0, 'the claim on the original due instant holds');
        assert.equal(formsSent(h).length, 3);
    });

    // The claim is keyed to the instant the form was ORIGINALLY due, so a form that
    // went out normally is already recorded and catch-up is a no-op. Asserted
    // through the record rather than through message counts, because that is the
    // mechanism doing the work.
    test('a form that posted normally is not posted a second time', async () => {
        const h = started();
        const dueAt = new Date('2026-09-30T00:00:00.000Z');
        const swordland = h.store
            .dump()
            [GID].events.find(ev => ev.presetKey === 'swordland_showdown' && ev.notify === 'prompt');
        await h.fires.claim(swordland.id, dueAt, 'sent');

        await scheduler.catchUpPrompts(GID);
        assert.ok(!formsSent(h).some(t => /Swordland/.test(t)), 'already handled');
    });

    // The bound that stops this becoming "replay everything that ever happened".
    test('not once the event it timed has passed', async () => {
        // Monday of week 4: week 3's battles are all behind us.
        const h = started(week3(), new Date('2026-10-05T12:00:00.000Z'));
        await scheduler.catchUpPrompts(GID);

        const titles = formsSent(h).join(' | ');
        assert.ok(!/Swordland/.test(titles), 'Sunday has been and gone');
        assert.ok(!/Tri-Alliance/.test(titles), 'so has Saturday');
    });

    test('nor one whose times are already set', async () => {
        const events = setUpFully();
        for (const ev of events) {
            if (ev.timeSource?.startsWith('legion_')) Object.assign(ev, { timeConfirmed: true, enabled: true });
        }
        const h = started(week3(events));
        await scheduler.catchUpPrompts(GID);

        assert.ok(!formsSent(h).some(t => /Swordland|Tri-Alliance/.test(t)), 'nothing left to ask');
    });

    // The path that repairs a server already in this state: restarting the bot.
    test('a restart posts them, and says so in the ops channel', async () => {
        const h = started();
        assert.equal(await scheduler.catchUpAllPrompts(), 3);

        assert.ok(
            h.ops.messages.some(([lvl, text]) => lvl === 'info' && /3 officer form\(s\).*were posted/.test(text)),
            'reported, because it is a late send and should not be silent'
        );
        assert.equal(await scheduler.catchUpAllPrompts(), 0, 'and a second restart posts none');
    });

    // The fault nobody reported: the catch-up runs on every config change, so it
    // fired on STEP ONE of the guided setup — picking the reminder channel. There is
    // no officer channel that early, so three officer forms were posted into the
    // general channel, pinging everyone, while the admin was still on step two.
    describe('a server part-way through setup', () => {
        test('gets nothing posted, because there is nowhere right to put it yet', async () => {
            // Channel picked, nothing else answered — exactly step two of the flow.
            const h = setup(guild(expandSeedSet(), { startDate: null, cycleAnchorDate: null }), { now: THURSDAY });

            assert.equal(await scheduler.catchUpPrompts(GID), 0);
            assert.equal(h.client.sent.length, 0, 'nothing in the general channel');
        });

        // The complement, or the guard would just be "never post": a server that
        // skipped the flow and configured by hand still gets its forms.
        test('but a fully configured one still does', async () => {
            const h = started();
            assert.equal(await scheduler.catchUpPrompts(GID), 3);
            assert.equal(h.client.sent.length, 3);
        });

        // An overdue question IS a setup step now, so holding on every outstanding
        // step would mean the form was never posted at all — leaving a ManageGuild
        // admin as the only person who could answer it, and taking the form out of
        // the officers' own channel.
        test('and an outstanding FORM step does not hold it back', async () => {
            const h = started();
            const { setupSteps } = require('../../src/domain/setup');

            const outstanding = setupSteps(h.store.dump()[GID], THURSDAY);
            assert.ok(outstanding.length, 'setup is not finished');
            assert.ok(
                outstanding.every(step => step.kind === 'form'),
                'and what is left is only forms'
            );
            assert.equal(await scheduler.catchUpPrompts(GID), 3, 'posted anyway');
        });
    });

    test('a guild with no channel is left alone', async () => {
        const h = started(week3(), THURSDAY);
        scheduler.schedule(GID, { ...week3()[GID], channelId: null });
        assert.equal(await scheduler.catchUpPrompts(GID), 0);
        assert.equal(h.client.sent.length, 0);
    });
});

// Viking is the only rotation-week event whose time the alliance picks rather than
// the game, so it is asked by a form on its own week like every other
// week-restricted event — but its answer is stable, not re-voted. A plain
// per-occurrence form would re-ask every fortnight and wipe the answer each time.
describe('reminder scheduler — a form that asks once', () => {
    const { expandSeedSet } = require('../../src/domain/catalog');

    // Monday 14 September 2026 is a Viking week (week 2 from this anchor), and the
    // form posts at 00:00 that morning.
    const MONDAY = '2026-09-14T00:00:00.000Z';
    const vikingWeek = (events = expandSeedSet()) =>
        guild(events, { startDate: '2026-09-01', cycleAnchorDate: '2026-09-07' });

    const titles = h => h.client.sent.filter(s => s.content?.embeds).map(s => s.content.embeds[0].toJSON().title);
    const hunts = h => h.store.dump()[GID].events.filter(ev => ev.phaseKey?.startsWith('hunt'));

    async function tickOver(h, from, to) {
        h.at(from);
        await scheduler.tick();
        h.at(to);
        await scheduler.tick();
    }

    test('asks while the time is missing', async () => {
        const h = setup(vikingWeek(), { now: new Date('2026-09-13T23:59:00.000Z') });
        await tickOver(h, '2026-09-13T23:59:00.000Z', '2026-09-14T00:00:30.000Z');

        assert.ok(titles(h).some(t => /Vikings Vengeance/.test(t)));
    });

    // Both halves in one test on purpose: fixing either by breaking the other is
    // the obvious wrong move, and the suite should not let it pass.
    test('stops once answered, and leaves the answer alone', async () => {
        const events = expandSeedSet();
        for (const ev of events) {
            if (ev.timeSource?.startsWith('viking_'))
                Object.assign(ev, { time: '20:00', timeConfirmed: true, enabled: true });
        }
        const h = setup(vikingWeek(events), { now: new Date('2026-09-13T23:59:00.000Z') });
        await tickOver(h, '2026-09-13T23:59:00.000Z', '2026-09-14T00:00:30.000Z');

        assert.ok(!titles(h).some(t => /Vikings Vengeance/.test(t)), 'nothing left to ask');
        assert.ok(
            hunts(h).every(h2 => h2.time === '20:00' && h2.timeConfirmed && h2.enabled),
            'a setup-scope answer survives its own form firing'
        );
        assert.equal(
            await h.fires.statusOf(
                h.store.dump()[GID].events.find(ev => ev.presetKey === 'vikings_vengeance' && ev.notify === 'prompt')
                    .id,
                new Date(MONDAY)
            ),
            'skipped',
            'recorded as what it was, not as a delivery'
        );
    });

    // The regression guard for the change above: a vote-decided time must STILL be
    // cleared when its form comes round, or week 1's hour fires in week 3.
    test('a per-occurrence form still clears last round’s answer', async () => {
        const events = expandSeedSet();
        for (const ev of events) {
            if (ev.timeSource?.startsWith('legion_')) {
                Object.assign(ev, { time: '20:00', timeConfirmed: true, enabled: true });
            }
        }
        // Wednesday of week 1 — Swordland's registration form.
        const h = setup(guild(events, { startDate: '2026-09-01', cycleAnchorDate: '2026-09-07' }), {
            now: new Date('2026-09-08T23:59:00.000Z')
        });
        await tickOver(h, '2026-09-08T23:59:00.000Z', '2026-09-09T00:00:30.000Z');

        // Swordland only: Tri-Alliance runs in week 3, so its form has not come
        // round and its times are rightly untouched.
        const saved = h.store.dump()[GID].events;
        const legions = saved.filter(ev => ev.presetKey === 'swordland_showdown' && ev.timeSource);
        assert.ok(
            legions.every(ev => ev.timeConfirmed === false && ev.enabled === false),
            'cleared, so last cycle’s hour cannot fire'
        );
        assert.ok(
            saved.filter(ev => ev.presetKey === 'tri_alliance_clash' && ev.timeSource).every(ev => ev.timeConfirmed),
            'and only the event whose form fired is cleared'
        );
        assert.ok(
            titles(h).some(t => /Swordland/.test(t)),
            'and the form asks again'
        );
    });
});
