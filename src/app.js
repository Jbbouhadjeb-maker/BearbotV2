const { Client, Events, GatewayIntentBits } = require('discord.js');

const { registerCommands } = require('./discord/commands/register');
const { createPanelRegistry } = require('./discord/panels');
const { createRouter } = require('./discord/router');
const { createRoutes } = require('./discord/routes');
const { buildPanel } = require('./discord/ui/panel');
const { createGiftCodeScanner } = require('./scheduler/giftCodeScanner');
const { createReminderScheduler } = require('./scheduler/reminderScheduler');
const { createGuildConfigStore } = require('./storage/guildConfigStore');

const SHUTDOWN_TIMEOUT_MS = 10_000;

// Wires the Discord client, stores, schedulers and interaction router together.
// Every dependency can be overridden, which is how the tests run without Discord.
function createApp({
    env,
    logger,
    client = new Client({ intents: [GatewayIntentBits.Guilds] }),
    guildConfigs = createGuildConfigStore(),
    accounts = require('./storage/jsonStorage'),
    giftCodes,
    redeemer,
    sources,
    clock = () => new Date(),
    exit = code => process.exit(code)
}) {
    // Kingshot services are loaded lazily so tests can inject fakes without loading Puppeteer.
    if (!giftCodes) {
        const GiftCodeManager = require('./kingshot/giftCodeManager');
        giftCodes = new GiftCodeManager();
    }
    if (!redeemer) {
        const KingshotRedeemer = require('./kingshot/redeemer');
        redeemer = new KingshotRedeemer();
    }
    if (!sources) {
        const { DiscordGiftCodeSource } = require('./kingshot/sources/discord');
        const KingshotWebsiteSource = require('./kingshot/sources/website');
        sources = [new KingshotWebsiteSource(), new DiscordGiftCodeSource(client, { channels: [] })];
    }

    const panels = createPanelRegistry({ render: buildPanel });
    const scheduler = createReminderScheduler({
        client,
        store: guildConfigs,
        logger,
        onGuildChanged: (guildId, config) => panels.refresh(guildId, config)
    });
    const scanner = createGiftCodeScanner({ client, manager: giftCodes, sources, settings: env.kingshot, logger });

    const ctx = { env, logger, client, guildConfigs, scheduler, panels, accounts, giftCodes, redeemer };
    const route = createRouter(createRoutes({ clock }), { logger });

    // Load, migrate, persist and schedule one guild's config.
    function resumeGuild(guildId) {
        const config = guildConfigs.load(guildId);
        guildConfigs.save(guildId, config); // persist any migration to the new shape
        scheduler.schedule(guildId, config);
    }

    async function onReady() {
        logger.info(`✅ Logged in as ${client.user.tag}`);

        registerCommands(client, { devGuildId: env.devGuildId, logger }).catch(err =>
            logger.error('❌ Failed to register commands:', err)
        );

        const guildIds = Object.keys(guildConfigs.loadAll());
        logger.info(`🗂️  Loaded config for ${guildIds.length} guild(s)`);
        guildIds.forEach(resumeGuild);

        accounts.ensureDataDir();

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
        resumeGuild(guild.id);
    });

    // Bot removed/kicked (or guild outage): cancel live jobs; keep saved config so a future
    // re-add restores everything.
    client.on(Events.GuildDelete, guild => {
        logger.info(`➖ Left guild ${guild.id} (${guild.name || ''}) — cancelling jobs (config kept)`);
        scheduler.clear(guild.id);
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
            scheduler.clearAll();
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

            clearTimeout(force);
            logger.info('👋 Shutdown complete');
        })();
        return shutdownPromise;
    }

    return { start, shutdown, ctx, route, scheduler, scanner, panels };
}

module.exports = { createApp };
