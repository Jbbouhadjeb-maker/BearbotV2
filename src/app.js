const { Client, Events, GatewayIntentBits } = require('discord.js');

const { syncCommands } = require('./discord/commands/sync');
const { createPanelRegistry } = require('./discord/panels');
const { createRouter } = require('./discord/router');
const { createRoutes } = require('./discord/routes');
const { buildPanel } = require('./discord/ui/panel');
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

    const panels = createPanelRegistry({ render: buildPanel, client, repo: guildConfigs });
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
    async function resumeGuild(guildId, name) {
        const config = await guildConfigs.load(guildId);
        await guildConfigs.save(guildId, config); // persist any migration to the new shape
        scheduler.schedule(guildId, config);
        await rememberName(guildId, name);
    }

    async function onReady() {
        logger.info(`✅ Logged in as ${client.user.tag}`);

        syncCommands(client, { devGuildId: env.devGuildId, logger, meta }).catch(err =>
            logger.error('❌ Failed to register commands:', err)
        );

        const guildIds = await guildConfigs.listGuildIds();
        logger.info(`🗂️  Loaded config for ${guildIds.length} guild(s)`);
        // The cached name backfills servers the bot joined before names were stored.
        for (const guildId of guildIds) await resumeGuild(guildId, client.guilds?.cache?.get(guildId)?.name);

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

    // Bot added/re-added to a server while running: resume reminders from saved config.
    // (Fires only on genuine joins, not for guilds already present at startup.)
    client.on(Events.GuildCreate, guild => {
        logger.info(`➕ Joined guild ${guild.id} (${guild.name}) — resuming schedule`);
        resumeGuild(guild.id, guild.name).catch(err => logger.error(`❌ [${guild.id}] resume failed:`, err));
    });

    // Servers get renamed; keep the stored name current so it doesn't go stale.
    client.on(Events.GuildUpdate, (oldGuild, newGuild) => {
        if (oldGuild?.name === newGuild?.name) return;
        logger.info(`✏️  Guild ${newGuild.id} renamed "${oldGuild?.name ?? ''}" → "${newGuild.name}"`);
        rememberName(newGuild.id, newGuild.name);
    });

    // Bot removed/kicked (or guild outage): cancel live jobs; keep saved config so a future
    // re-add restores everything.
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
