const { afterEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Events } = require('discord.js');

const { createApp } = require('../../src/app');
const { commandDefinitions } = require('../../src/discord/commands/definitions');
const { loadEnv } = require('../../src/config/env');
const { silentLogger } = require('../../src/lib/logger');
const {
    createFakeGiftCodes,
    createFakeRedeemer,
    createMemoryAccounts,
    createMemoryGuildConfigStore,
    createMemoryMeta
} = require('../helpers/fakeContext');
const { fakeInteraction } = require('../helpers/fakeInteraction');

function fakeClient() {
    const client = new EventEmitter();
    client.user = { tag: 'BearBot#0001' };
    client.commandSets = [];
    client.application = {
        commands: { set: async (defs, guildId) => client.commandSets.push({ defs, guildId }) }
    };
    client.channels = { fetch: async id => ({ id, isTextBased: () => true, send: async () => {} }) };
    client.logins = [];
    client.login = async token => client.logins.push(token);
    client.destroyed = 0;
    client.destroy = async () => {
        client.destroyed++;
    };
    return client;
}

const daily = { id: 'e1', name: 'Bear', emoji: '🐻', type: 'daily', time: '12:00', lead: 0, days: [], enabled: true };

async function waitFor(condition, what) {
    for (let n = 0; n < 50; n++) {
        if (condition()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`timed out waiting for ${what}`);
}

let app;
afterEach(async () => app?.shutdown('test-cleanup'));

function build({ envVars = {}, guilds = {}, redeemer = createFakeRedeemer(), exit = () => {} } = {}) {
    const client = fakeClient();
    const guildConfigs = createMemoryGuildConfigStore(guilds);
    const giftCodes = createFakeGiftCodes();
    const scans = [];
    giftCodes.scanSources = async sources => {
        scans.push(sources);
        return [];
    };
    app = createApp({
        env: loadEnv({ DC_TOKEN: 'secret-token', ...envVars }),
        logger: silentLogger,
        client,
        guildConfigs,
        accounts: createMemoryAccounts(),
        meta: createMemoryMeta(),
        giftCodes,
        redeemer,
        sources: [{ name: 'fake-source' }],
        exit
    });
    return { client, guildConfigs, redeemer, scans };
}

describe('app', () => {
    test('start logs in with the token', async () => {
        const { client } = build();
        await app.start();
        assert.deepEqual(client.logins, ['secret-token']);
    });

    test('on ready: registers commands globally, resumes guilds, starts services', async () => {
        const legacy = { channelId: 'c1', bear1: '12:00' };
        const { client, guildConfigs, redeemer, scans } = build({
            guilds: { g1: { channelId: 'c1', timezone: 'UTC', events: [daily] }, g2: legacy }
        });

        client.emit(Events.ClientReady);
        await waitFor(() => scans.length === 1, 'initial gift code scan');

        assert.deepEqual(client.commandSets, [{ defs: commandDefinitions, guildId: undefined }]);
        assert.equal(app.scheduler.jobsFor('g1').length, 1);
        assert.equal(app.scheduler.jobsFor('g2').length, 0, 'legacy interval event has no start date');
        assert.equal(guildConfigs.dump().g2.events[0].name, 'Bear Trap 1', 'migration persisted');
        assert.ok(redeemer.calls.some(c => c.method === 'initialize'));
        assert.deepEqual(scans[0], [{ name: 'fake-source' }]);
        assert.equal(app.scanner.isRunning(), true);
    });

    test('DEV_GUILD_ID registers commands in that guild only', async () => {
        const { client, scans } = build({ envVars: { DEV_GUILD_ID: '123456789012345678' } });
        client.emit(Events.ClientReady);
        await waitFor(() => scans.length === 1, 'startup');
        assert.equal(client.commandSets[0].guildId, '123456789012345678');
    });

    test('AUTO_REDEEM_ENABLED=false skips browser initialisation; KINGSHOT_ENABLED=false skips the scanner', async () => {
        const { client, redeemer, scans } = build({
            envVars: { AUTO_REDEEM_ENABLED: 'false', KINGSHOT_ENABLED: 'false' }
        });
        client.emit(Events.ClientReady);
        await waitFor(() => client.commandSets.length === 1, 'command registration');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(redeemer.calls.length, 0);
        assert.equal(scans.length, 0);
        assert.equal(app.scanner.isRunning(), false);
    });

    test('joining a guild resumes its schedule; leaving cancels it but keeps config', async () => {
        const { client, guildConfigs } = build({ guilds: { g1: { channelId: 'c1', events: [daily] } } });

        client.emit(Events.GuildCreate, { id: 'g1', name: 'Alliance' });
        await waitFor(() => app.scheduler.jobsFor('g1').length === 1, 'schedule resumed');

        client.emit(Events.GuildDelete, { id: 'g1', name: 'Alliance' });
        assert.equal(app.scheduler.jobsFor('g1').length, 0);
        assert.equal(guildConfigs.dump().g1.events.length, 1);
    });

    test('a brand-new guild gets a default config saved on join', async () => {
        const { client, guildConfigs } = build();
        client.emit(Events.GuildCreate, { id: 'new-guild', name: 'New' });
        await waitFor(() => guildConfigs.dump()['new-guild'], 'default config saved');
        assert.deepEqual(guildConfigs.dump()['new-guild'].events, []);
    });

    test('interactions are routed', async () => {
        const { client } = build({ guilds: { g1: { channelId: 'c1', events: [] } } });
        const interaction = fakeInteraction({ kind: 'command', name: 'today', guildId: 'g1' });
        client.emit(Events.InteractionCreate, interaction);
        await waitFor(() => interaction.calls.length === 1, 'reply');
        assert.equal(interaction.calls[0].method, 'reply');
    });

    test('shutdown is idempotent and cleans everything up', async () => {
        const { client, redeemer, scans } = build({ guilds: { g1: { channelId: 'c1', events: [daily] } } });
        client.emit(Events.ClientReady);
        await waitFor(() => scans.length === 1, 'startup');

        const first = app.shutdown('SIGTERM');
        const second = app.shutdown('SIGINT');
        assert.equal(first, second, 'repeated signals share one shutdown');
        await first;

        assert.equal(app.scanner.isRunning(), false);
        assert.equal(app.scheduler.jobsFor('g1').length, 0);
        assert.equal(redeemer.calls.filter(c => c.method === 'shutdown').length, 1);
        assert.equal(client.destroyed, 1);
    });

    test('shutdown still destroys the client when the redeemer fails to close', async () => {
        const redeemer = createFakeRedeemer();
        redeemer.shutdown = async () => Promise.reject(new Error('browser hung'));
        const { client } = build({ redeemer });
        await app.shutdown('SIGTERM');
        assert.equal(client.destroyed, 1);
    });

    test('startup errors after login are logged, not thrown', async () => {
        const redeemer = createFakeRedeemer();
        const { client, scans } = build({ redeemer });
        redeemer.initialize = async () => Promise.reject(new Error('no chromium'));
        client.emit(Events.ClientReady);
        await waitFor(() => scans.length === 1, 'scanner still starts');
    });
});
