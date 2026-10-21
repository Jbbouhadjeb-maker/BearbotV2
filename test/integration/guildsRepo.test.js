const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { effectiveLead } = require('../../src/domain/events');
const { createGuildsRepo } = require('../../src/storage/repos/guilds');
const { openTestDb } = require('../helpers/testDb');

const createRepo = () => createGuildsRepo(openTestDb());

describe('guilds repo', () => {
    test('an unknown guild loads as a default config and is not stored', async () => {
        const repo = createRepo();
        assert.deepEqual(await repo.load('g1'), {
            startDate: null,
            channelId: null,
            mentionRole: null,
            events: [],
            name: null
        });
        assert.deepEqual(await repo.listGuildIds(), [], 'loading must not create the guild');
    });

    test('saves guild settings and events, keeping their order', async () => {
        const repo = createRepo();
        const config = {
            startDate: '2026-06-28',
            channelId: 'c1',
            mentionRole: 'r1',
            events: [
                {
                    id: 'e1',
                    name: 'Bear 1',
                    emoji: '🐻',
                    type: 'interval',
                    time: '12:00',
                    lead: 10,
                    intervalHours: 48,
                    days: [],
                    date: null,
                    message: null,
                    enabled: true
                },
                {
                    id: 'e2',
                    name: 'Arena',
                    emoji: '⚔️',
                    type: 'weekly',
                    time: '20:00',
                    lead: 15,
                    intervalHours: 48,
                    days: [1, 4],
                    date: null,
                    message: 'go',
                    enabled: false
                }
            ]
        };
        await repo.save('g1', config);

        const loaded = await repo.load('g1');
        assert.deepEqual(loaded, {
            ...config,
            name: null,
            cycleAnchorDate: null,
            leaderRole: null,
            leaderChannelId: null,
            // A server that has set none of these gets the defaults back, so
            // callers never have to branch on "not configured".
            defaultLead: 10,
            digestTimes: ['01:00', '08:00', '14:00'],
            digestEnabled: true,
            // A hand-built event round-trips with the preset columns empty and
            // its time taken as given — nobody types a time they do not mean.
            events: config.events.map(ev => ({
                ...ev,
                cycleWeeks: null,
                repeatDays: null,
                anchorDate: null,
                presetKey: null,
                phaseKey: null,
                groupId: null,
                audience: null,
                timeSource: null,
                timeConfirmed: true,
                // A hand-built event is a moment with a lead someone chose, so
                // it keeps both rather than following the server default.
                notify: 'reminder',
                leadOverride: ev.lead,
                collects: null,
                timeSetBy: null,
                timeOffset: null,
                // Nobody has said how many times this occurrence is asking for,
                // which is not the same as none.
                expectedCount: null
            }))
        });
        assert.deepEqual(await repo.listGuildIds(), ['g1']);
    });

    test('saving replaces the event list instead of appending', async () => {
        const repo = createRepo();
        const event = id => ({
            id,
            name: id,
            emoji: '📌',
            type: 'daily',
            time: '12:00',
            lead: 0,
            intervalHours: 48,
            days: [],
            date: null,
            message: null,
            enabled: true
        });

        await repo.save('g1', { channelId: 'c1', events: [event('a'), event('b')] });
        await repo.save('g1', { channelId: 'c1', events: [event('b')] });

        const config = await repo.load('g1');
        assert.deepEqual(
            config.events.map(e => e.id),
            ['b']
        );
    });

    test('one guild’s save does not touch another guild', async () => {
        const repo = createRepo();
        await repo.save('g1', { channelId: 'c1', events: [] });
        await repo.save('g2', { channelId: 'c2', events: [] });
        assert.equal((await repo.load('g1')).channelId, 'c1');
        assert.equal((await repo.load('g2')).channelId, 'c2');
    });

    test('the real legacy fixture round-trips through the database', async () => {
        const repo = createRepo();
        const fixture = require('../fixtures/legacy-config.json');

        for (const [guildId, config] of Object.entries(fixture)) {
            await repo.save(guildId, config);
        }

        for (const [guildId, config] of Object.entries(fixture)) {
            const loaded = await repo.load(guildId);
            assert.equal(loaded.channelId, config.channelId);
            assert.equal(loaded.startDate, config.startDate ?? null);
            assert.deepEqual(
                loaded.events.map(e => [e.id, e.name, e.type, e.time, e.lead, e.days, e.enabled]),
                config.events.map(e => [e.id, e.name, e.type, e.time, e.lead, e.days ?? [], e.enabled !== false])
            );
        }
    });

    test('stores the server name and exposes it through load', async () => {
        const repo = createRepo();
        assert.equal(await repo.getName('g1'), null);

        assert.equal(await repo.setName('g1', 'Bear Alliance'), true);
        assert.equal(await repo.getName('g1'), 'Bear Alliance');
        assert.equal((await repo.load('g1')).name, 'Bear Alliance');
    });

    test('an unchanged name is not rewritten', async () => {
        const db = openTestDb();
        const repo = createGuildsRepo(db);
        const stamp = () => db.prepare('SELECT name_updated_at FROM guilds WHERE guild_id = ?').get('g1');

        await repo.setName('g1', 'Bear Alliance');
        const first = stamp();

        await new Promise(r => setTimeout(r, 5));
        assert.equal(await repo.setName('g1', 'Bear Alliance'), false, 'the same name is a no-op');
        assert.deepEqual(stamp(), first, 'name_updated_at is untouched');

        assert.equal(await repo.setName('g1', 'Bear Alliance II'), true);
        assert.notDeepEqual(stamp(), first, 'a real rename bumps the timestamp');
    });

    test('an empty name is ignored', async () => {
        const repo = createRepo();
        assert.equal(await repo.setName('g1', ''), false);
        assert.equal(await repo.setName('g1', null), false);
        assert.equal(await repo.getName('g1'), null);
    });

    test('names and settings do not clobber each other', async () => {
        const repo = createRepo();
        await repo.setName('g1', 'Bear Alliance');
        await repo.save('g1', { channelId: 'c1', events: [] });
        assert.equal(await repo.getName('g1'), 'Bear Alliance', 'save must not wipe the name');

        await repo.setName('g1', 'Renamed');
        const config = await repo.load('g1');
        assert.equal(config.channelId, 'c1', 'setName must not wipe the settings');
        assert.equal(config.name, 'Renamed');
    });

    test('stores and clears the panel message location', async () => {
        const repo = createRepo();
        assert.equal(await repo.getPanel('g1'), null);

        await repo.setPanel('g1', 'chan-1', 'msg-1');
        assert.deepEqual(await repo.getPanel('g1'), { channelId: 'chan-1', messageId: 'msg-1' });

        // Setting the panel must not wipe the guild's settings.
        await repo.save('g1', { channelId: 'c1', events: [] });
        assert.deepEqual(await repo.getPanel('g1'), { channelId: 'chan-1', messageId: 'msg-1' });

        await repo.setPanel('g1', null, null);
        assert.equal(await repo.getPanel('g1'), null);
    });
});

// `resetConfig` clears a server by leaving keys OFF the object rather than nulling
// them, relying on the repo's `??` defaults. That is what lets a reset need no
// migration and no delete statement — so it is worth proving through real SQLite
// rather than through the in-memory store, which keeps the object verbatim.
describe('resetting a guild', () => {
    const { resetConfig } = require('../../src/domain/setup');
    const { expandSeedSet } = require('../../src/domain/catalog');

    test('a config with the keys left off round-trips to nulls and defaults', async () => {
        const repo = createRepo();
        await repo.setName('g1', 'Bear Alliance'); // its own column, written only here
        await repo.save('g1', {
            channelId: 'c1',
            mentionRole: 'r1',
            leaderChannelId: 'lc1',
            leaderRole: 'lr1',
            startDate: '2026-06-28',
            cycleAnchorDate: '2026-06-22',
            defaultLead: 30,
            digestTimes: ['09:00'],
            events: expandSeedSet()
        });

        await repo.save('g1', resetConfig(await repo.load('g1')));
        const after = await repo.load('g1');

        assert.deepEqual(
            [
                after.channelId,
                after.mentionRole,
                after.leaderChannelId,
                after.leaderRole,
                after.startDate,
                after.cycleAnchorDate
            ],
            [null, null, null, null, null, null]
        );
        assert.equal(after.defaultLead, 10, 'back to the default rather than the server’s old 30');
        assert.deepEqual(after.digestTimes, ['01:00', '08:00', '14:00']);
        // `save` does not write the name column at all — `setName` owns it — so the
        // server keeps its name through a reset without anything arranging that.
        assert.equal(after.name, 'Bear Alliance', 'what the server is called is not setup');
        assert.equal(after.events.length, expandSeedSet().length);
    });

    test('the old event rows are gone, not added to', async () => {
        const repo = createRepo();
        await repo.save('g1', { channelId: 'c1', events: [...expandSeedSet(), ...expandSeedSet()] });
        await repo.save('g1', resetConfig(await repo.load('g1')));

        assert.equal((await repo.load('g1')).events.length, expandSeedSet().length);
    });
});

describe('the reminder lead', () => {
    const seeded = () => {
        const { expandSeedSet } = require('../../src/domain/catalog');
        return expandSeedSet();
    };

    // This only went wrong on the SECOND save: `lead` is NOT NULL, so a row that
    // follows the default reads back as 0, and a naive `??` then stored that 0 as
    // a deliberate choice — freezing the event onto whatever the default was.
    test('following the server default survives repeated saves', async () => {
        const repo = createRepo();
        const config = { channelId: 'c1', defaultLead: 15, events: seeded() };
        await repo.save('g1', config);

        for (let i = 0; i < 3; i++) await repo.save('g1', await repo.load('g1'));

        const bear = (await repo.load('g1')).events.find(ev => ev.phaseKey === 'bear_1');
        assert.equal(bear.leadOverride, null, 'still following the default, not pinned to it');
    });

    test('changing the server default moves the events that follow it', async () => {
        const repo = createRepo();
        await repo.save('g1', { channelId: 'c1', defaultLead: 15, events: seeded() });

        const config = await repo.load('g1');
        config.defaultLead = 45;
        await repo.save('g1', config);

        const after = await repo.load('g1');
        assert.equal(
            effectiveLead(
                after.events.find(ev => ev.phaseKey === 'bear_1'),
                after
            ),
            45
        );
    });

    test('and leaves alone the ones that do not', async () => {
        const repo = createRepo();
        await repo.save('g1', { channelId: 'c1', defaultLead: 15, events: seeded() });

        const config = await repo.load('g1');
        config.defaultLead = 45;
        await repo.save('g1', config);

        const after = await repo.load('g1');
        const kvk = after.events.find(ev => ev.presetKey === 'kvk_castle_battle');
        assert.equal(effectiveLead(kvk, after), 30, 'KvK shields up 30 minutes early whatever the server says');
    });

    test('an explicit 0 is a choice, not an absence', async () => {
        const repo = createRepo();
        const ev = { id: 'a', name: 'Now', emoji: '📌', type: 'daily', time: '12:00', days: [], leadOverride: 0 };
        await repo.save('g1', { channelId: 'c1', defaultLead: 30, events: [ev] });

        const after = await repo.load('g1');
        assert.equal(effectiveLead(after.events[0], after), 0, 'on time, not 30 minutes before');
    });
});
