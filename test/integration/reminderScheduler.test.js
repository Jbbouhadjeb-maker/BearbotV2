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
    return {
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
