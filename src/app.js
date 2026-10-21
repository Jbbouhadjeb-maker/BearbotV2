const { Client, Events, GatewayIntentBits } = require('discord.js');

const { syncCommands } = require('./discord/commands/sync');
const { createPanelRegistry } = require('./discord/panels');
const { createRouter } = require('./discord/router');
const { createRoutes } = require('./discord/routes');
const { checkRouting, firstWritableChannel } = require('./discord/permissions');
const { buildWelcome, buildWelcomeBack } = require('./discord/ui/welcome');
const { buildPanel } = require('./discord/ui/panel');
const { expandSeedSet } = require('./domain/catalog');
const { createOps, silentOps } = require('./lib/ops');
const { createGiftCodeScanner } = require('./scheduler/giftCodeScanner');
const { createReminderScheduler } = require('./scheduler/reminderScheduler');
const { closeDb } = require('./storage/db');
const { createAccountsRepo } = require('./storage/repos/accounts');
const { createGiftCodesRepo } = require('./storage/repos/giftCodes');
const { createGuildsRepo } = require('./storage/repos/guilds');
const { createMetaRepo } = require('./storage/repos/meta');
const { createReminderFiresRepo } = require('./storage/repos/reminderFires');

const SHUTDOWN_TIMEOUT_MS = 10_000;

// Wires the Discord client, stores, schedulers and interaction router together.
// Every dependency can be overridden, which is how the tests run without Discord.
function createApp({
    env,
    logger,
    db = null,
    client = new Client({ intents: [GatewayIntentBits.Guilds] }),
    guildConfigs = db ? createGuildsRepo(db) : null,
    accounts = db ? createAccountsRepo(db) : null,
    meta = db ? createMetaRepo(db) : null,
    giftCodeRepo = db ? createGiftCodesRepo(db) : null,
    fires = db ? createReminderFiresRepo(db) : null,
    ops = env.opsWebhookUrl ? createOps({ webhookUrl: env.opsWebhookUrl, logger }) : silentOps,
    giftCodes,
    redeemer,
    sources,
    clock = () => new Date(),
    exit = code => process.exit(code)
}) {
    // Kingshot services are loaded lazily so tests can inject fakes without loading Puppeteer.
    if (!giftCodes) {
        const GiftCodeManager = require('./kingshot/giftCodeManager');
        giftCodes = new GiftCodeManager({ repo: giftCodeRepo });
    }
    if (!redeemer) {
        const KingshotRedeemer = require('./kingshot/redeemer');
        redeemer = new KingshotRedeemer({ repo: giftCodeRepo });
    }
    if (!sources) {
        const { DiscordGiftCodeSource } = require('./kingshot/sources/discord');
        const KingshotWebsiteSource = require('./kingshot/sources/website');
        sources = [new KingshotWebsiteSource(), new DiscordGiftCodeSource(client, { channels: [] })];
    }

    const panels = createPanelRegistry({ render: buildPanel, client, repo: guildConfigs, issuesFor: checkRouting });
    const scheduler = createReminderScheduler({
        client,
        store: guildConfigs,
        logger,
        fires,
        ops,
        clock,
        tickSeconds: env.schedulerTickSeconds,
        onGuildChanged: (guildId, config) => panels.refresh(guildId, config)
    });
    const scanner = createGiftCodeScanner({ client, manager: giftCodes, sources, settings: env.kingshot, logger });

    const ctx = { env, logger, client, guildConfigs, scheduler, panels, accounts, giftCodes, redeemer, meta };
    const route = createRouter(createRoutes({ clock }), { logger });

    // Remembering the server name is a convenience for reading the database later,
    // so a failure here must never stop the guild being scheduled.
    async function rememberName(guildId, name) {
        if (!name) return;
        try {
            await guildConfigs.setName(guildId, name);
        } catch (err) {
            logger.warn(`⚠️  [${guildId}] could not store the server name:`, err.message);
        }
    }

    // Load, migrate, persist and schedule one guild's config.
    // Is the bot still in this server?
    //
    // Config outlives membership on purpose, so the database holds servers the bot
    // has been removed from. Scheduling those re-arms every reminder on the next
    // restart: each fire claims its row, fails the channel fetch and raises an ops
    // alert, forever. GuildDelete only clears the schedule of the running process.
    //
    // Fails OPEN. No cache at all means no information — an injected client in the
    // tests — not "not a member", and treating it as the latter would be a bot that
    // silently stops reminding anyone. Only a cache that demonstrably lacks the
    // server is taken as proof.
    //
    // Membership, not availability: an outage marks a guild unavailable but keeps
    // it cached, and an outage is not a removal.
    function stillAMember(guildId) {
        const cache = client.guilds?.cache;
        return !cache ? true : cache.has(guildId);
    }

    async function resumeGuild(guildId, name) {
        const config = await guildConfigs.load(guildId);
        await guildConfigs.save(guildId, config); // persist any migration to the new shape
        scheduler.schedule(guildId, config);
        await rememberName(guildId, name);
    }

    // A server that has never had an event starts with the standard ones already
    // there, dormant, so setup is filling in times rather than building a list
    // from nothing.
    //
    // Still guarded on being empty even though the caller now decides: two
    // GuildCreate events for the same server would otherwise race into a double
    // seed, and the guard costs nothing.
    async function seedNewGuild(guildId) {
        const config = await guildConfigs.load(guildId);
        if (config.events.length) return 0;

        const rows = expandSeedSet();
        if (!rows.length) return 0;

        config.events = rows;
        await guildConfigs.save(guildId, config);
        scheduler.schedule(guildId, config);
        return rows.length;
    }

    // Says hello — either for the first time, or to a server whose setup was kept.
    //
    // A failure here must never stop the guild being scheduled: the same treatment
    // rememberName gets, for the same reason. This is a courtesy, not the job.
    async function welcome(guild, build) {
        try {
            const channel = firstWritableChannel(guild);
            if (!channel) {
                logger.info(`🤫 [${guild.id}] nowhere to introduce myself — no channel I can post in`);
                return;
            }
            const config = await guildConfigs.load(guild.id);
            await channel.send(build(config));
            logger.info(`👋 [${guild.id}] introduced myself in #${channel.name}`);
        } catch (err) {
            logger.warn(`⚠️  [${guild.id}] could not post a welcome:`, err.message);
        }
    }

    async function onReady() {
        logger.info(`✅ Logged in as ${client.user.tag}`);

        // A failed registration is the most USER-VISIBLE failure this bot has and was
        // the only one that did not alert: startup carried on, the bot looked
        // healthy, and Discord quietly kept whatever command set it already had — so
        // a command that exists in the code and works when invoked is simply absent,
        // with nothing anywhere saying why.
        //
        // Still not fatal. A bot whose reminders fire with a stale command list is
        // far better than one that refuses to start.
        syncCommands(client, { devGuildId: env.devGuildId, logger, meta, ops }).catch(err => {
            const scope = env.devGuildId ? `guild ${env.devGuildId}` : 'globally';
            logger.error(
                `❌ Failed to register commands ${scope} — Discord still has the PREVIOUS set, ` +
                    'so any command added or renamed since then will not appear. ' +
                    'Run `npm run commands:deploy` once the cause is fixed. Cause:',
                err
            );
            ops.error(
                `Could not register slash commands ${scope}: ${err.message}. ` +
                    'Discord still has the previous set — new or renamed commands are missing for every server.'
            );
        });

        const guildIds = await guildConfigs.listGuildIds();
        const mine = guildIds.filter(stillAMember);
        const left = guildIds.length - mine.length;

        logger.info(`🗂️  Loaded config for ${guildIds.length} guild(s)`);
        if (left) {
            // Said once, at startup, rather than as an alert per failed send.
            logger.info(`🚪 Skipping ${left} server(s) the bot is no longer in — their setup is kept for a re-add`);
        }
        // The cached name backfills servers the bot joined before names were stored.
        for (const guildId of mine) await resumeGuild(guildId, client.guilds?.cache?.get(guildId)?.name);

        // Started after the guilds are loaded, so the first tick sees them all.
        await scheduler.start();
        ops.info(`Started as ${client.user.tag} — ${guildIds.length} guild(s) loaded.`);

        if (env.autoRedeemEnabled) {
            try {
                await redeemer.initialize();
                logger.info('✅ Kingshot auto-redeemer initialized');
            } catch (error) {
                logger.warn('⚠️  Kingshot auto-redeemer initialization failed:', error.message);
            }
        } else {
            logger.info('⏸️  Kingshot auto-redeemer disabled (AUTO_REDEEM_ENABLED=false)');
        }

        scanner.start().catch(err => logger.error('❌ Gift code scanner failed to start:', err));
    }

    client.once(Events.ClientReady, () => onReady().catch(err => logger.error('❌ Startup after login failed:', err)));

    client.on(Events.InteractionCreate, interaction => route(interaction, ctx));

    // Bot added or re-added to a server while running: resume reminders from the
    // saved config, seeding one that has never been here before.
    //
    // Fires only on a genuine join — a guild returning from an outage emits
    // GuildAvailable, and one already present at startup arrives before the client
    // is ready. So this really is "somebody invited the bot".
    client.on(Events.GuildCreate, guild => {
        logger.info(`➕ Joined guild ${guild.id} (${guild.name}) — resuming schedule`);
        onJoin(guild).catch(err => logger.error(`❌ [${guild.id}] resume failed:`, err));
    });

    // Read BEFORE resumeGuild, which writes a row for a server that had none: after
    // it, a first join and a re-add are indistinguishable.
    //
    // A server that is known but has no events — an admin deleted them all — is
    // reseeded and welcomed as new, which is the honest description of what it is
    // about to get.
    async function onJoin(guild) {
        const known = (await guildConfigs.load(guild.id)).events.length > 0;
        await resumeGuild(guild.id, guild.name);

        if (known) {
            logger.info(`🔁 [${guild.id}] setup kept from last time — nothing reseeded`);
            await welcome(guild, buildWelcomeBack);
            return;
        }

        const seeded = await seedNewGuild(guild.id);
        if (!seeded) return;
        logger.info(`📚 [${guild.id}] seeded ${seeded} standard event phases (all dormant)`);
        await welcome(guild, buildWelcome);
    }

    // Servers get renamed; keep the stored name current so it doesn't go stale.
    client.on(Events.GuildUpdate, (oldGuild, newGuild) => {
        if (oldGuild?.name === newGuild?.name) return;
        logger.info(`✏️  Guild ${newGuild.id} renamed "${oldGuild?.name ?? ''}" → "${newGuild.name}"`);
        rememberName(newGuild.id, newGuild.name);
    });

    // Bot removed or kicked: cancel live jobs; keep the saved config so a future
    // re-add restores everything. An outage emits GuildUnavailable instead, so this
    // really is a removal and not a blip.
    //
    // Clearing here covers the running process only. The startup membership check
    // is what stops the next restart re-arming a server the bot has left.
    client.on(Events.GuildDelete, guild => {
        scheduler.clear(guild.id);
        // Discord can send a partial guild here, so fall back to the stored name.
        Promise.resolve(guild.name ?? guildConfigs.getName?.(guild.id))
            .catch(() => null)
            .then(name => logger.info(`➖ Left guild ${guild.id} (${name || ''}) — cancelling jobs (config kept)`));
    });

    client.on(Events.Error, err => logger.error('❌ client error:', err));
    client.on(Events.Warn, msg => logger.warn('⚠️  client warn:', msg));

    async function start() {
        logger.info('🔌 Logging in to Discord...');
        await client.login(env.discordToken);
    }

    let shutdownPromise = null;

    // Idempotent: repeated signals share one shutdown. Forces exit if cleanup hangs.
    function shutdown(signal = 'shutdown') {
        if (shutdownPromise) return shutdownPromise;
        shutdownPromise = (async () => {
            logger.info(`🛑 ${signal} received — shutting down...`);
            const force = setTimeout(() => {
                logger.error(`❌ Shutdown took longer than ${SHUTDOWN_TIMEOUT_MS / 1000}s — forcing exit`);
                exit(1);
            }, SHUTDOWN_TIMEOUT_MS);
            force.unref?.();

            scanner.stop();
            scheduler.stop();
            scheduler.clearAll();
            ops.info(`Shutting down (${signal}).`);
            await ops.flush();
            try {
                await redeemer.shutdown();
                logger.info('✅ Kingshot auto-redeemer shutdown complete');
            } catch (error) {
                logger.warn('⚠️  Error shutting down auto-redeemer:', error.message);
            }
            try {
                await client.destroy();
            } catch (error) {
                logger.warn('⚠️  Error destroying Discord client:', error.message);
            }
            if (db) closeDb(db);

            clearTimeout(force);
            logger.info('👋 Shutdown complete');
        })();
        return shutdownPromise;
    }

    return { start, shutdown, ctx, route, scheduler, scanner, panels };
}

module.exports = { createApp };
