// Runs the real app wiring against a real database, so a mistake in the repository
// wiring is caught even though every other integration test uses fakes.
const { afterEach, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Events } = require('discord.js');

const { createApp } = require('../../src/app');
const { loadEnv } = require('../../src/config/env');
const { silentLogger } = require('../../src/lib/logger');
const { createFakeRedeemer, createFakeGiftCodes } = require('../helpers/fakeContext');
const { fakeInteraction } = require('../helpers/fakeInteraction');
const { openDb } = require('../../src/storage/db');
const { openTestDb } = require('../helpers/testDb');

const GUILD_ID = 'guild-1';

// `registry` stands in for Discord's own copy of the commands, keyed by scope. It is
// passed in rather than held on the client because Discord's copy OUTLIVES the
// connection: a restart gets a new client and still finds the commands it registered
// last time. A per-client store would make every restart look like a wiped set.
function fakeClient({ guildNames = {}, registry = new Map() } = {}) {
    const client = new EventEmitter();
    client.user = { tag: 'BearBot#0001' };
    client.commandSets = [];
    client.registry = registry;
    client.application = {
        commands: {
            set: async (defs, guildId) => {
                registry.set(guildId ?? 'global', defs);
                client.commandSets.push({ defs, guildId });
            },
            fetch: async ({ guildId } = {}) => {
                const defs = registry.get(guildId ?? 'global') ?? [];
                return new Map(defs.map((cmd, i) => [String(i), cmd]));
            }
        }
    };
    client.channels = { fetch: async id => ({ id, isTextBased: () => true, send: async () => {} }) };
    // Mirrors discord.js: the client caches the guilds it's in, names included.
    client.guilds = { cache: new Map(Object.entries(guildNames).map(([id, name]) => [id, { id, name }])) };
    client.login = async () => {};
    client.destroy = async () => {};
    return client;
}

let app;
let dir;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bearbot-app-'));
});

afterEach(async () => {
    await app?.shutdown('test-cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
});

// A database on disk, for the tests that shut the app down and start it again
// (shutdown closes the handle, which would discard an in-memory database).
const openFileDb = () => openDb(path.join(dir, 'bearbot.db'));

function build(db, clientOptions) {
    const client = fakeClient(clientOptions);
    app = createApp({
        env: loadEnv({ DC_TOKEN: 'secret-token', KINGSHOT_ENABLED: 'false', AUTO_REDEEM_ENABLED: 'false' }),
        logger: silentLogger,
        db,
        client,
        giftCodes: createFakeGiftCodes(),
        redeemer: createFakeRedeemer(),
        sources: []
    });
    return client;
}

const send = async (interaction, ctx) => {
    await app.route(interaction, ctx);
    return interaction;
};

// Event handlers do their database work asynchronously, so tests wait for the effect.
async function waitFor(condition, what) {
    for (let n = 0; n < 50; n++) {
        if (await condition()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`timed out waiting for ${what}`);
}

const daily = { id: 'e1', name: 'Bear', emoji: '🐻', type: 'daily', time: '12:00', lead: 0, days: [], enabled: true };

describe('app on SQLite', () => {
    test('/register writes an account that /accounts reads back', async () => {
        const db = openTestDb();
        build(db);

        await send(
            fakeInteraction({
                kind: 'command',
                name: 'register',
                guildId: GUILD_ID,
                options: { player_id: '123456', kingdom: '42', name: 'Main' }
            }),
            app.ctx
        );

        assert.deepEqual(db.prepare('SELECT discord_user_id, name, player_id, kingdom FROM accounts').all(), [
            { discord_user_id: 'user-1', name: 'Main', player_id: '123456', kingdom: '42' }
        ]);

        const list = await send(fakeInteraction({ kind: 'command', name: 'accounts', guildId: GUILD_ID }), app.ctx);
        assert.match(JSON.stringify(list.calls[0].payload), /123456/);
    });

    test('adding an event through /config persists it and schedules it', async () => {
        const db = openTestDb();
        build(db);
        await app.ctx.guildConfigs.save(GUILD_ID, { channelId: 'channel-1', events: [] });

        await send(
            fakeInteraction({
                kind: 'modal',
                customId: 'evt_addmodal',
                guildId: GUILD_ID,
                admin: true,
                fields: { name: 'Bear Trap', time: '12:00', message: '' }
            }),
            app.ctx
        );

        const events = db.prepare('SELECT name, type, time, enabled FROM events WHERE guild_id = ?').all(GUILD_ID);
        assert.deepEqual(events, [{ name: 'Bear Trap', type: 'daily', time: '12:00', enabled: 1 }]);
        assert.equal(app.scheduler.jobsFor(GUILD_ID).length, 1, 'the new event is scheduled');
    });

    test('a restart reloads guilds from the database and reschedules them', async () => {
        const db = openFileDb();
        build(db);
        await app.ctx.guildConfigs.save(GUILD_ID, { channelId: 'channel-1', events: [] });
        await send(
            fakeInteraction({
                kind: 'modal',
                customId: 'evt_addmodal',
                guildId: GUILD_ID,
                admin: true,
                fields: { name: 'Bear Trap', time: '12:00', message: '' }
            }),
            app.ctx
        );
        await app.shutdown('restart');

        // Same database file, brand new app: what the first run saved must come
        // back. The guild is in the client's cache because the bot is still in it —
        // startup skips stored servers it has been removed from.
        const client = build(openFileDb(), { guildNames: { [GUILD_ID]: 'Bear Alliance' } });
        client.emit(Events.ClientReady);
        for (let n = 0; n < 50 && app.scheduler.jobsFor(GUILD_ID).length === 0; n++) {
            await new Promise(resolve => setImmediate(resolve));
        }

        assert.equal(app.scheduler.jobsFor(GUILD_ID).length, 1, 'the saved event is rescheduled after a restart');
        assert.equal((await app.ctx.guildConfigs.load(GUILD_ID)).events[0].name, 'Bear Trap');
    });

    test('joining a server stores its name', async () => {
        const db = openTestDb();
        const client = build(db);
        const storedName = () => db.prepare('SELECT name FROM guilds WHERE guild_id = ?').get(GUILD_ID)?.name;

        client.emit(Events.GuildCreate, { id: GUILD_ID, name: 'Bear Alliance' });
        await waitFor(() => storedName() === 'Bear Alliance', 'the name to be stored');
    });

    test('renaming a server updates the stored name', async () => {
        const db = openTestDb();
        const client = build(db);
        const storedName = () => db.prepare('SELECT name FROM guilds WHERE guild_id = ?').get(GUILD_ID)?.name;

        client.emit(Events.GuildCreate, { id: GUILD_ID, name: 'Bear Alliance' });
        await waitFor(() => storedName() === 'Bear Alliance', 'the first name');

        client.emit(Events.GuildUpdate, { id: GUILD_ID, name: 'Bear Alliance' }, { id: GUILD_ID, name: 'Ice Kingdom' });
        await waitFor(() => storedName() === 'Ice Kingdom', 'the rename to be stored');
    });

    test('startup backfills names for servers joined earlier', async () => {
        let db = openFileDb();
        const storedName = () => db.prepare('SELECT name FROM guilds WHERE guild_id = ?').get(GUILD_ID)?.name;

        // A guild saved before names were stored, as an upgraded install would have.
        build(db);
        await app.ctx.guildConfigs.save(GUILD_ID, { channelId: 'channel-1', events: [] });
        assert.equal(storedName(), null, 'no name yet');
        await app.shutdown('restart'); // this closes the first handle

        db = openFileDb();
        const client = build(db, { guildNames: { [GUILD_ID]: 'Bear Alliance' } });
        client.emit(Events.ClientReady);
        await waitFor(() => storedName() === 'Bear Alliance', 'the backfilled name');
    });

    test('a failure storing the name still leaves the guild scheduled', async () => {
        const db = openTestDb();
        const client = build(db);
        app.ctx.guildConfigs.setName = async () => {
            throw new Error('disk on fire');
        };
        await app.ctx.guildConfigs.save(GUILD_ID, { channelId: 'channel-1', events: [daily] });

        client.emit(Events.GuildCreate, { id: GUILD_ID, name: 'Bear Alliance' });
        await waitFor(() => app.scheduler.jobsFor(GUILD_ID).length === 1);
    });

    test('commands are registered once and then skipped on the next start', async () => {
        const discord = new Map();
        const first = build(openFileDb(), { registry: discord });
        first.emit(Events.ClientReady);
        for (let n = 0; n < 50 && first.commandSets.length === 0; n++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        assert.equal(first.commandSets.length, 1);
        await app.shutdown('restart');

        const second = build(openFileDb(), { registry: discord });
        second.emit(Events.ClientReady);
        for (let n = 0; n < 50; n++) await new Promise(resolve => setImmediate(resolve));
        assert.equal(second.commandSets.length, 0, 'unchanged definitions are not re-registered');
    });

    // The complement, through the real meta repo: the stored hash still matches, so
    // before the drift check this start logged "unchanged" and left the server with
    // no commands at all. Which is what a removal and re-add does to a guild's set.
    test('but a start that finds Discord empty registers again', async () => {
        const discord = new Map();
        const first = build(openFileDb(), { registry: discord });
        first.emit(Events.ClientReady);
        for (let n = 0; n < 50 && first.commandSets.length === 0; n++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        await app.shutdown('restart');

        discord.clear(); // Discord dropped them; the hash in the database did not change

        const second = build(openFileDb(), { registry: discord });
        second.emit(Events.ClientReady);
        for (let n = 0; n < 50 && second.commandSets.length === 0; n++) {
            await new Promise(resolve => setImmediate(resolve));
        }
        assert.equal(second.commandSets.length, 1, 'the wiped set was noticed and replaced');
    });
});
