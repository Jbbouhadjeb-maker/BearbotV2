const { afterEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Events } = require('discord.js');

const { createApp } = require('../../src/app');
const { expandSeedSet } = require('../../src/domain/catalog');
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

// `memberOf` undefined leaves the client with no `guilds` property at all, which
// is what most of these tests want and what the startup check must treat as "no
// information" rather than as "not a member".
function fakeClient({ memberOf } = {}) {
    const client = new EventEmitter();
    if (memberOf) client.guilds = { cache: new Map(memberOf.map(id => [id, { id, name: id }])) };
    client.user = { tag: 'BearBot#0001' };
    client.commandSets = [];
    client.application = {
        commands: {
            set: async (defs, guildId) => client.commandSets.push({ defs, guildId }),
            // Echoes back whatever was last registered, so the drift check agrees
            // unless a test deliberately makes it disagree.
            fetch: async () => {
                const last = client.commandSets[client.commandSets.length - 1];
                const defs = last ? last.defs : [];
                return new Map(defs.map((cmd, i) => [String(i), cmd]));
            }
        }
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

function build({ envVars = {}, guilds = {}, memberOf, redeemer = createFakeRedeemer(), ops, exit = () => {} } = {}) {
    const client = fakeClient({ memberOf });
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
        ...(ops ? { ops } : {}),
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

    // The most user-visible failure the bot has, and the only one that did not
    // alert: startup carried on, the bot looked healthy, and Discord quietly kept
    // the command set it already had — so a command that exists in the code and
    // works when invoked was simply absent, with nothing saying why.
    describe('when Discord refuses the slash commands', () => {
        const collectingOps = () => {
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
        };

        const failing = async () => {
            const ops = collectingOps();
            const { client, scans } = build({ ops, envVars: { DEV_GUILD_ID: '123456789012345678' } });
            client.application.commands.set = async () => {
                throw new Error('Missing Access');
            };
            client.emit(Events.ClientReady);
            await waitFor(() => scans.length === 1, 'startup to finish anyway');
            return ops;
        };

        test('it is reported to ops, not only to the log', async () => {
            const ops = await failing();
            const alert = ops.messages.find(
                ([level, text]) => level === 'error' && /register slash commands/.test(text)
            );

            assert.ok(alert, 'nothing reached the ops channel');
            assert.match(alert[1], /Missing Access/, 'and says what Discord actually said');
        });

        test('and says the command list is now stale, which is the actionable part', async () => {
            const [, text] = (await failing()).messages.find(([level]) => level === 'error');

            assert.match(text, /previous set/, 'the consequence, not just the error');
            assert.match(text, /123456789012345678/, 'and where it failed');
        });

        // Reminders matter more than the command list: a bot that refuses to start
        // helps nobody.
        test('but the bot still starts and still schedules', async () => {
            const ops = collectingOps();
            const { client, scans } = build({ ops, guilds: { g1: { channelId: 'c1', events: [daily] } } });
            client.application.commands.set = async () => {
                throw new Error('Missing Access');
            };

            client.emit(Events.ClientReady);
            await waitFor(() => scans.length === 1, 'startup');

            assert.equal(app.scheduler.jobsFor('g1').length, 1, 'reminders are unaffected');
            assert.equal(app.scanner.isRunning(), true);
        });
    });

    test('DEV_GUILD_ID registers commands in that guild only', async () => {
        const { client, scans } = build({ envVars: { DEV_GUILD_ID: '123456789012345678' } });
        client.emit(Events.ClientReady);
        await waitFor(() => scans.length === 1, 'startup');
        assert.equal(client.commandSets[0].guildId, '123456789012345678');
    });

    // Registering to one guild REPLACES the global set for that guild rather than
    // adding to it, so every other server keeps whatever was registered globally
    // last. That is how the bot came to show two commands in one server and eleven
    // in another, while the startup log read like success.
    describe('DEV_GUILD_ID while the bot is in several servers', () => {
        const collecting = () => {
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
        };

        const startWith = async ({ memberOf, devGuildId }) => {
            const ops = collecting();
            const { client, scans } = build({
                ops,
                memberOf,
                ...(devGuildId ? { envVars: { DEV_GUILD_ID: devGuildId } } : {})
            });
            client.emit(Events.ClientReady);
            await waitFor(() => scans.length === 1, 'startup');
            return ops.messages.filter(([, text]) => /DEV_GUILD_ID/.test(text));
        };

        test('warns that the other servers see a different, possibly stale set', async () => {
            const warnings = await startWith({
                memberOf: ['123456789012345678', '999999999999999999'],
                devGuildId: '123456789012345678'
            });

            assert.equal(warnings.length, 1, 'the scope trap reached the ops channel');
            assert.match(warnings[0][1], /other 1 server/, 'and says how many servers are affected');
        });

        test('stays quiet when that guild is the only server', async () => {
            const warnings = await startWith({
                memberOf: ['123456789012345678'],
                devGuildId: '123456789012345678'
            });

            assert.deepEqual(warnings, []);
        });

        test('stays quiet when registering globally', async () => {
            const warnings = await startWith({ memberOf: ['123456789012345678', '999999999999999999'] });

            assert.deepEqual(warnings, []);
        });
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

    // Config outlives membership on purpose, so the database holds servers the bot
    // has been removed from. Scheduling those re-armed every reminder on the next
    // restart: each fire claimed its row, failed the channel fetch and raised an
    // ops alert — for a server nobody could receive anything in.
    describe('a server the bot has left', () => {
        const two = { g1: { channelId: 'c1', events: [daily] }, g2: { channelId: 'c2', events: [daily] } };

        test('is not rescheduled at startup, but the one it is still in is', async () => {
            const { client } = build({ guilds: two, memberOf: ['g1'] });
            client.emit(Events.ClientReady);
            await waitFor(() => app.scheduler.jobsFor('g1').length === 1, 'the server it is in');

            assert.equal(app.scheduler.jobsFor('g2').length, 0, 'g2 is not a member — nothing armed');
        });

        test('keeps its setup, ready for a re-add', async () => {
            const { client, guildConfigs } = build({ guilds: two, memberOf: ['g1'] });
            client.emit(Events.ClientReady);
            await waitFor(() => app.scheduler.jobsFor('g1').length === 1, 'startup');

            assert.equal(guildConfigs.dump().g2.events.length, 1);
        });

        // The failure mode this must never have. A client with no membership
        // information is every other test in this file and any future refactor;
        // reading that as "not a member" is a bot that silently stops reminding
        // anyone, everywhere, with nothing in the logs to say why.
        test('no membership information at all means schedule it, not skip it', async () => {
            const { client } = build({ guilds: two });
            client.emit(Events.ClientReady);
            await waitFor(() => app.scheduler.jobsFor('g1').length === 1, 'startup');

            assert.equal(app.scheduler.jobsFor('g2').length, 1, 'both still scheduled — absence of proof is not proof');
        });
    });

    test('a brand-new guild is seeded with the standard events, all dormant', async () => {
        const { client, guildConfigs } = build();
        client.emit(Events.GuildCreate, { id: 'new-guild', name: 'New' });
        await waitFor(() => guildConfigs.dump()['new-guild']?.events.length, 'seeded config saved');

        const events = guildConfigs.dump()['new-guild'].events;
        assert.deepEqual(
            events,
            expandSeedSet().map((ev, i) => ({ ...ev, id: events[i].id, groupId: events[i].groupId }))
        );
        assert.ok(
            events.every(ev => ev.presetKey),
            'every seeded row knows which catalog entry it came from'
        );

        // The guarantee the whole feature rests on: joining a server must not
        // arrange to send anything at a time nobody chose.
        const live = events.filter(ev => ev.enabled);
        assert.ok(
            live.every(ev => ev.timeConfirmed),
            'nothing is enabled without a confirmed time'
        );
    });

    test('rejoining a guild that already has events does not seed it again', async () => {
        const { client, guildConfigs } = build({ guilds: { g1: { channelId: 'c1', events: [daily] } } });
        client.emit(Events.GuildCreate, { id: 'g1', name: 'Back' });
        await waitFor(() => guildConfigs.dump().g1, 'config saved');
        assert.equal(guildConfigs.dump().g1.events.length, 1, 'existing events left alone');
    });

    // The guarantee existing servers are owed: the catalog is never pushed on them.
    // Seeding is reachable only from a JOIN, so a restart cannot introduce it — and
    // nothing asserted that at the app level, so a later change to onReady could
    // have taken it away in silence.
    describe('starting up never seeds', () => {
        test('a server with its own events keeps exactly those', async () => {
            const mine = { ...daily, id: 'mine', name: 'Our Bear Trap' };
            const { client, guildConfigs } = build({ guilds: { g1: { channelId: 'c1', events: [mine] } } });

            client.emit(Events.ClientReady);
            await waitFor(() => app.scheduler.jobsFor('g1').length === 1, 'the guild to be resumed');

            assert.deepEqual(
                guildConfigs.dump().g1.events.map(ev => ev.id),
                ['mine'],
                'nothing was added alongside their own'
            );
        });

        // The sharper claim: an admin who deleted everything stays empty until they
        // ask, rather than being re-seeded behind their back on the next restart.
        test('and a server with no events at all stays empty', async () => {
            const { client, guildConfigs } = build({ guilds: { g1: { channelId: 'c1', events: [] } } });

            client.emit(Events.ClientReady);
            await waitFor(() => app.scanner.isRunning(), 'startup to finish');

            assert.deepEqual(guildConfigs.dump().g1.events, [], 'seeding is for joins, not for restarts');
        });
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

// Without a welcome the bot seeds two dozen events, logs a line to a console
// nobody is reading, and waits — so an admin has no signal it did anything and
// no reason to type /config.
describe('introducing itself on join', () => {
    const writable = () => ({
        id: 'general',
        name: 'general',
        position: 0,
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
        sent: [],
        send: async payload => sentTo.push({ channel: 'general', payload })
    });
    let sentTo;

    const guildWith = channel => ({
        id: 'new-guild',
        name: 'New',
        members: { me: { permissions: { has: () => true } } },
        systemChannel: channel,
        channels: { cache: new Map(channel ? [[channel.id, channel]] : []) }
    });

    test('posts once, naming the three things that must happen', async () => {
        sentTo = [];
        const { client, guildConfigs } = build();
        client.emit(Events.GuildCreate, guildWith(writable()));
        await waitFor(() => sentTo.length, 'welcome posted');

        assert.equal(sentTo.length, 1);
        assert.equal(sentTo[0].channel, 'general', 'the system channel');

        const embed = sentTo[0].payload.embeds[0].toJSON();
        assert.match(embed.title, /BearTrapBot is here/);
        assert.match(embed.fields[0].value, /📢 Channel/);
        assert.match(embed.fields[1].value, /🔄 Rotation Week/);
        // Derived: the welcome counts the times only the alliance knows, and the
        // catalog decides how many that is.
        const { awaitingSetup } = require('../../src/domain/catalog');
        const waiting = expandSeedSet().filter(awaitingSetup).length;
        assert.match(embed.fields[2].name, new RegExp(`${waiting} times`));
        assert.ok(guildConfigs.dump()['new-guild'].events.length, 'and the events were seeded');
    });

    // A re-add used to be silent, because the welcome is gated on the server
    // having been seeded and a returning one is not. So nobody could tell whether
    // the old setup had survived, which is exactly what people ask.
    test('a re-added server is told its setup was kept', async () => {
        sentTo = [];
        const { client, guildConfigs } = build({ guilds: { g1: { channelId: 'c1', events: [daily] } } });
        client.emit(Events.GuildCreate, { ...guildWith(writable()), id: 'g1' });
        await waitFor(() => sentTo.length, 'welcome-back posted');

        const embed = sentTo[0].payload.embeds[0].toJSON();
        assert.match(embed.title, /BearTrapBot is back/);
        assert.match(embed.description, /previous setup was kept/);
        assert.match(embed.fields[0].value, /<#c1>/, 'and names where reminders go');

        assert.equal(guildConfigs.dump().g1.events.length, 1, 'nothing was reseeded over the top');
    });

    // A courtesy must never cost the server its reminders.
    test('a guild with nowhere to post is still seeded and scheduled', async () => {
        sentTo = [];
        const { client, guildConfigs } = build();
        client.emit(Events.GuildCreate, guildWith(null));
        await waitFor(() => guildConfigs.dump()['new-guild']?.events.length, 'seeded anyway');

        assert.deepEqual(sentTo, []);
        assert.ok(app.scheduler.jobsFor('new-guild') !== undefined);
    });
});
