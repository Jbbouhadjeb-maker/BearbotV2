const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { syncCommands } = require('../../src/discord/commands/sync');
const { silentLogger } = require('../../src/lib/logger');
const { createMemoryMeta } = require('../helpers/fakeContext');

const DEFINITIONS = [{ name: 'config', description: 'Open panel' }];

function fakeClient() {
    const sets = [];
    return {
        sets,
        application: { commands: { set: async (defs, guildId) => sets.push({ defs, guildId }) } }
    };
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

    test('unchanged definitions are not re-registered', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();
        const options = { devGuildId: null, logger: silentLogger, meta, definitions: DEFINITIONS };

        await syncCommands(client, options);
        const second = await syncCommands(client, options);

        assert.equal(second.registered, false);
        assert.equal(client.sets.length, 1, 'Discord was called only once');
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

    test('force re-registers even when the hash matches', async () => {
        const client = fakeClient();
        const meta = createMemoryMeta();
        const options = { devGuildId: null, logger: silentLogger, meta, definitions: DEFINITIONS };

        await syncCommands(client, options);
        const forced = await syncCommands(client, { ...options, force: true });

        assert.equal(forced.registered, true);
        assert.equal(client.sets.length, 2);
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
});
