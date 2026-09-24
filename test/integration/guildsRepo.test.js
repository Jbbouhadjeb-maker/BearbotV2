const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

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
            events: config.events.map(ev => ({ ...ev, cycleWeeks: null, repeatDays: null, anchorDate: null }))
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
