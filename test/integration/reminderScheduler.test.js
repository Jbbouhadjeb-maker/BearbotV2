const { afterEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { nextFireAfter } = require('../../src/domain/schedule');
const { silentLogger } = require('../../src/lib/logger');
const { createReminderScheduler } = require('../../src/scheduler/reminderScheduler');
const { createMemoryGuildConfigStore } = require('../helpers/fakeContext');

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

// A date `days` from now as YYYY-MM-DD (UTC), for once-events that must be in the future.
function utcDateIn(days) {
    return new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
}

function fakeClient() {
    const sent = [];
    return {
        sent,
        channels: {
            fetch: async id => ({ name: `chan-${id}`, send: async content => sent.push({ channelId: id, content }) })
        }
    };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const toDate = invocation => (invocation?.toDate ? invocation.toDate() : invocation);

let scheduler;
afterEach(() => scheduler?.clearAll()); // node-schedule timers would keep the test process alive

function setup(config, { onGuildChanged } = {}) {
    const client = fakeClient();
    const store = createMemoryGuildConfigStore({ [GID]: config });
    const changed = [];
    scheduler = createReminderScheduler({
        client,
        store,
        logger: silentLogger,
        onGuildChanged: onGuildChanged ?? (async (guildId, cfg) => changed.push({ guildId, cfg }))
    });
    return { client, store, changed };
}

function guild(events, props = {}) {
    return { startDate: '2026-01-01', channelId: 'channel-1', mentionRole: null, timezone: 'UTC', events, ...props };
}

describe('reminderScheduler', () => {
    test('schedules nothing without a channel', () => {
        const config = guild([event()], { channelId: null });
        setup(config);
        scheduler.schedule(GID, config);
        assert.equal(scheduler.jobsFor(GID).length, 0);
    });

    test('ignores a missing config', () => {
        setup(guild([]));
        scheduler.schedule(GID, null);
        assert.equal(scheduler.jobsFor(GID).length, 0);
    });

    test('schedules one job per valid enabled event and skips invalid ones', () => {
        const config = guild([
            event({ id: 'daily' }),
            event({ id: 'weekly', type: 'weekly', days: [1, 3] }),
            event({ id: 'interval', type: 'interval' }),
            event({ id: 'once', type: 'once', date: utcDateIn(3) }),
            event({ id: 'disabled', enabled: false }),
            event({ id: 'bad-time', time: '99:99' }),
            event({ id: 'weekly-no-days', type: 'weekly', days: [] }),
            event({ id: 'once-past', type: 'once', date: '2020-01-01' }),
            event({ id: 'once-no-date', type: 'once', date: null })
        ]);
        setup(config);
        scheduler.schedule(GID, config);
        assert.deepEqual(
            scheduler.jobsFor(GID).map(j => j.ev.id),
            ['daily', 'weekly', 'interval', 'once']
        );
    });

    test('interval events need a guild start date', () => {
        const config = guild([event({ type: 'interval' })], { startDate: null });
        setup(config);
        scheduler.schedule(GID, config);
        assert.equal(scheduler.jobsFor(GID).length, 0);
    });

    // Cross-checks the node-schedule rules against domain/schedule (the two must agree until
    // Phase 3 replaces this scheduler with one built on nextFireAfter).
    for (const ev of [
        event({ id: 'daily', time: '06:15', lead: 10 }),
        event({ id: 'weekly', type: 'weekly', days: [0, 4], time: '20:00', lead: 5 }),
        event({ id: 'interval', type: 'interval', intervalHours: 36, time: '21:40', lead: 10 }),
        event({ id: 'once', type: 'once', date: utcDateIn(2), time: '13:00', lead: 30 })
    ]) {
        test(`next run matches nextFireAfter for a ${ev.id} event`, () => {
            const config = guild([ev]);
            setup(config);
            scheduler.schedule(GID, config);
            const [{ job }] = scheduler.jobsFor(GID);
            const expected = nextFireAfter(ev, config, new Date());
            assert.equal(toDate(job.nextInvocation()).toISOString(), expected.toISOString());
        });
    }

    test('firing sends the reminder with the mention to the channel', async () => {
        const config = guild([event({ name: 'Bear Trap', lead: 10 })], { mentionRole: 'role-1' });
        const { client } = setup(config);
        scheduler.schedule(GID, config);

        scheduler.jobsFor(GID)[0].job.invoke();
        await flush();

        assert.deepEqual(client.sent, [
            { channelId: 'channel-1', content: '<@&role-1> 🐻 **Bear Trap in 10 minutes** ⏰' }
        ]);
    });

    test('a one-time event removes itself after firing and refreshes the panel', async () => {
        const once = event({ id: 'once', name: 'Kingdom Event', type: 'once', date: utcDateIn(2) });
        const config = guild([once, event({ id: 'daily' })]);
        const { client, store, changed } = setup(config);
        scheduler.schedule(GID, config);
        assert.equal(scheduler.jobsFor(GID).length, 2);

        scheduler
            .jobsFor(GID)
            .find(j => j.ev.id === 'once')
            .job.invoke();
        await flush();

        assert.equal(client.sent.length, 1);
        assert.deepEqual(
            store.dump()[GID].events.map(e => e.id),
            ['daily']
        );
        assert.deepEqual(
            scheduler.jobsFor(GID).map(j => j.ev.id),
            ['daily']
        );
        assert.equal(changed.length, 1);
        assert.deepEqual(
            changed[0].cfg.events.map(e => e.id),
            ['daily']
        );
    });

    test('a failing panel refresh after a one-time fire is swallowed', async () => {
        const config = guild([event({ type: 'once', date: utcDateIn(2) })]);
        setup(config, { onGuildChanged: async () => Promise.reject(new Error('panel gone')) });
        scheduler.schedule(GID, config);
        assert.doesNotThrow(() => scheduler.jobsFor(GID)[0].job.invoke());
        await flush();
    });

    test('a failed send is logged, not thrown', async () => {
        const config = guild([event()]);
        setup(config);
        const errors = [];
        scheduler = createReminderScheduler({
            client: { channels: { fetch: async () => Promise.reject(new Error('Missing Access')) } },
            store: createMemoryGuildConfigStore({ [GID]: config }),
            logger: { ...silentLogger, error: (...args) => errors.push(args) }
        });
        scheduler.schedule(GID, config);
        scheduler.jobsFor(GID)[0].job.invoke();
        await flush();
        await flush();
        assert.equal(errors.length, 1);
    });

    test('rescheduling replaces previous jobs; clear and clearAll cancel them', () => {
        const config = guild([event(), event({ id: 'e2' })]);
        setup(config);
        scheduler.schedule(GID, config);
        const firstJobs = scheduler.jobsFor(GID).map(j => j.job);

        scheduler.schedule(GID, { ...config, events: [event({ id: 'only' })] });
        assert.deepEqual(
            scheduler.jobsFor(GID).map(j => j.ev.id),
            ['only']
        );
        assert.ok(
            firstJobs.every(job => job.nextInvocation() === null),
            'old jobs cancelled'
        );

        scheduler.schedule('guild-2', config);
        scheduler.clear(GID);
        assert.equal(scheduler.jobsFor(GID).length, 0);
        assert.equal(scheduler.jobsFor('guild-2').length, 2);

        scheduler.clearAll();
        assert.equal(scheduler.jobsFor('guild-2').length, 0);
        scheduler.clear('never-scheduled'); // no-op
    });
});
