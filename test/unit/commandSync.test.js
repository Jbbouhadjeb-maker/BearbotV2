const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { syncCommands, clearGuildCommands } = require('../../src/discord/commands/sync');
const { silentLogger } = require('../../src/lib/logger');
const { createMemoryMeta } = require('../helpers/fakeContext');

const DEFINITIONS = [{ name: 'config', description: 'Open panel' }];

// Mirrors what ApplicationCommandManager#fetch returns: a Collection keyed by id.
function collection(commands) {
    return new Map(commands.map((cmd, i) => [String(i), cmd]));
}

// `live` is what Discord claims to hold. Defaults to agreeing with whatever was
// last registered, which is the normal case.
function fakeClient({ live = null, fetchError = null, guilds = [] } = {}) {
    const sets = [];
    const fetches = [];
    const client = {
        sets,
        fetches,
        guilds: { cache: new Map(guilds.map(g => [g.id, g])) },
        application: {
            commands: {
                set: async (defs, guildId) => {
                    sets.push({ defs, guildId });
                },
                fetch: async options => {
                    fetches.push(options);
                    if (fetchError) throw fetchError;
                    if (live) return collection(live);
                    const last = sets[sets.length - 1];
                    return collection(last ? last.defs : []);
                }
            }
        }
    };
    return client;
}

describe('syncCommands', () => {
    test('registers globally on the first run and stores the hash', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();

        const result = await syncCommands(client, {
            devGuildId: null,
            logger: silentLogger,
            meta,
            definitions: DEFINITIONS
        });

        assert.equal(result.registered, true);
        assert.deepEqual(client.sets, [{ defs: DEFINITIONS, guildId: undefined }]);
        assert.equal(await meta.get('commands_hash:global'), result.hash);
    });

    test('unchanged definitions are not re-registered when Discord agrees', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();
        const options = { devGuildId: null, logger: silentLogger, meta, definitions: DEFINITIONS };

        await syncCommands(client, options);
        const second = await syncCommands(client, options);

        assert.equal(second.registered, false);
        assert.equal(client.sets.length, 1, 'Discord was written to only once');
        assert.equal(client.fetches.length, 1, 'the skip was checked against Discord, not just the hash');
    });

    test('changed definitions are re-registered', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();

        await syncCommands(client, { devGuildId: null, logger: silentLogger, meta, definitions: DEFINITIONS });
        await syncCommands(client, {
            devGuildId: null,
            logger: silentLogger,
            meta,
            definitions: [...DEFINITIONS, { name: 'today', description: 'Today' }]
        });

        assert.equal(client.sets.length, 2);
    });

    test('force re-registers even when the hash matches, without asking Discord', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();
        const options = { devGuildId: null, logger: silentLogger, meta, definitions: DEFINITIONS };

        await syncCommands(client, options);
        const forced = await syncCommands(client, { ...options, force: true });

        assert.equal(forced.registered, true);
        assert.equal(client.sets.length, 2);
        assert.equal(client.fetches.length, 0, 'there is nothing to learn when registering regardless');
    });

    test('the dev guild has its own hash, so switching scope re-registers', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();
        const base = { logger: silentLogger, meta, definitions: DEFINITIONS };

        await syncCommands(client, { ...base, devGuildId: null });
        await syncCommands(client, { ...base, devGuildId: '123456789012345678' });

        assert.deepEqual(
            client.sets.map(s => s.guildId),
            [undefined, '123456789012345678']
        );
        assert.ok(await meta.get('commands_hash:guild:123456789012345678'));
    });

    describe('when Discord has drifted from the stored hash', () => {
        // The hash records what WE last sent. Discord's copy can change without us —
        // removing the bot from a guild drops that guild's commands — and before this
        // the bot skipped registration for ever and logged "unchanged".
        const base = { devGuildId: null, logger: silentLogger, definitions: DEFINITIONS };

        test('an empty set re-registers — the removed-and-re-added case', async () => {
            const meta = createMemoryMeta({ 'commands_hash:global': hashOf(DEFINITIONS) });
            const client = fakeClient({ live: [] });

            const result = await syncCommands(client, { ...base, meta });

            assert.equal(result.registered, true);
            assert.deepEqual(client.sets, [{ defs: DEFINITIONS, guildId: undefined }]);
        });

        test('a missing command re-registers', async () => {
            const definitions = [...DEFINITIONS, { name: 'help', description: 'Help' }];
            const meta = createMemoryMeta({ 'commands_hash:global': hashOf(definitions) });
            const client = fakeClient({ live: [{ name: 'config' }] });

            const result = await syncCommands(client, { ...base, definitions, meta });

            assert.equal(result.registered, true);
        });

        test('an extra command re-registers', async () => {
            const meta = createMemoryMeta({ 'commands_hash:global': hashOf(DEFINITIONS) });
            const client = fakeClient({ live: [{ name: 'config' }, { name: 'ghost' }] });

            const result = await syncCommands(client, { ...base, definitions: DEFINITIONS, meta });

            assert.equal(result.registered, true);
        });

        test('a rename re-registers', async () => {
            const meta = createMemoryMeta({ 'commands_hash:global': hashOf(DEFINITIONS) });
            const client = fakeClient({ live: [{ name: 'configure' }] });

            const result = await syncCommands(client, { ...base, definitions: DEFINITIONS, meta });

            assert.equal(result.registered, true);
        });

        test('the same names with extra fields Discord adds is NOT drift', async () => {
            // The guard against a comparison so strict it re-registers on every boot.
            const meta = createMemoryMeta({ 'commands_hash:global': hashOf(DEFINITIONS) });
            const client = fakeClient({
                live: [
                    {
                        name: 'config',
                        id: '999',
                        version: '12345',
                        description: 'Open panel',
                        default_member_permissions: '32',
                        name_localizations: { fr: 'config' },
                        options: []
                    }
                ]
            });

            const result = await syncCommands(client, { ...base, definitions: DEFINITIONS, meta });

            assert.equal(result.registered, false);
            assert.equal(client.sets.length, 0);
        });

        test('an unreadable set registers anyway — no information is not agreement', async () => {
            const meta = createMemoryMeta({ 'commands_hash:global': hashOf(DEFINITIONS) });
            const client = fakeClient({ fetchError: new Error('503 Service Unavailable') });

            const result = await syncCommands(client, { ...base, definitions: DEFINITIONS, meta });

            assert.equal(result.registered, true);
            assert.equal(client.sets.length, 1);
        });

        test('the dev guild is checked against its own scope, not the global one', async () => {
            const devGuildId = '123456789012345678';
            const meta = createMemoryMeta({ [`commands_hash:guild:${devGuildId}`]: hashOf(DEFINITIONS) });
            const client = fakeClient({ live: [{ name: 'config' }] });

            await syncCommands(client, { ...base, devGuildId, definitions: DEFINITIONS, meta });

            assert.deepEqual(client.fetches, [{ guildId: devGuildId }]);
        });
    });

    describe('the DEV_GUILD_ID warning', () => {
        // The fault that started this: the log said "Registered 11 commands in dev
        // guild …", which reads like success, and was — for one server out of three.
        const guilds = [
            { id: '111111111111111111', name: 'minion werk' },
            { id: '222222222222222222', name: 'someone else' },
            { id: '333333333333333333', name: 'a third' }
        ];

        function fakeOps() {
            const alerts = [];
            return { alerts, info: m => alerts.push(m), warn: m => alerts.push(m), error: m => alerts.push(m) };
        }

        test('fires when the bot is in more servers than the dev guild', async () => {
            const ops = fakeOps();
            const client = fakeClient({ guilds });

            await syncCommands(client, {
                devGuildId: '111111111111111111',
                logger: silentLogger,
                meta: createMemoryMeta(),
                definitions: DEFINITIONS,
                ops
            });

            assert.equal(ops.alerts.length, 1);
            assert.match(ops.alerts[0], /minion werk/);
            assert.match(ops.alerts[0], /other 2 server/);
        });

        test('stays quiet when the dev guild is the only server', async () => {
            const ops = fakeOps();
            const client = fakeClient({ guilds: [guilds[0]] });

            await syncCommands(client, {
                devGuildId: '111111111111111111',
                logger: silentLogger,
                meta: createMemoryMeta(),
                definitions: DEFINITIONS,
                ops
            });

            assert.deepEqual(ops.alerts, []);
        });

        test('stays quiet when registering globally, however many servers', async () => {
            const ops = fakeOps();
            const client = fakeClient({ guilds });

            await syncCommands(client, {
                devGuildId: null,
                logger: silentLogger,
                meta: createMemoryMeta(),
                definitions: DEFINITIONS,
                ops
            });

            assert.deepEqual(ops.alerts, []);
        });
    });
});

describe('clearGuildCommands', () => {
    test('empties the guild set so the guild falls back to global, and forgets its hash', async () => {
        const guildId = '123456789012345678';
        const client = fakeClient();
        const meta = createMemoryMeta({ [`commands_hash:guild:${guildId}`]: 'stale' });

        await clearGuildCommands(client, { guildId, logger: silentLogger, meta });

        assert.deepEqual(client.sets, [{ defs: [], guildId }]);
        assert.equal(await meta.get(`commands_hash:guild:${guildId}`), null);
    });
});

function hashOf(definitions) {
    return require('crypto').createHash('sha256').update(JSON.stringify(definitions)).digest('hex');
}
