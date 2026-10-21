#!/usr/bin/env node
// Forces a slash-command re-registration, bypassing the stored definitions hash.
// Useful after a failed deploy or when Discord's copy has drifted.
//
// With `--clear-guild <id>` it instead REMOVES that guild's own commands, so the
// guild falls back to the global set. Needed when a server was used as a
// DEV_GUILD_ID: its guild commands shadow the global ones of the same name and
// would otherwise keep serving an old copy for ever.
require('dotenv').config({ quiet: true });

const { Client, Events, GatewayIntentBits } = require('discord.js');

const { loadEnv } = require('../src/config/env');
const { syncCommands, clearGuildCommands } = require('../src/discord/commands/sync');
const { createLogger } = require('../src/lib/logger');
const { openDb } = require('../src/storage/db');
const { createMetaRepo } = require('../src/storage/repos/meta');

const logger = createLogger();

// `--clear-guild <id>` or `--clear-guild=<id>`.
function parseClearGuild(argv) {
    const at = argv.findIndex(arg => arg === '--clear-guild' || arg.startsWith('--clear-guild='));
    if (at === -1) return null;

    const inline = argv[at].split('=')[1];
    const guildId = inline || argv[at + 1];
    if (!guildId || !/^\d{17,20}$/.test(guildId)) {
        logger.error('❌ --clear-guild needs a Discord server ID, e.g. npm run commands:clear -- 123456789012345678');
        process.exit(1);
    }
    return guildId;
}

const clearGuildId = parseClearGuild(process.argv.slice(2));

let env;
try {
    env = loadEnv();
} catch (err) {
    logger.error(`❌ ${err.message}`);
    process.exit(1);
}

const db = openDb(env.databasePath, { logger });
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async () => {
    const meta = createMetaRepo(db);
    try {
        if (clearGuildId) {
            await clearGuildCommands(client, { guildId: clearGuildId, logger, meta });
        } else {
            await syncCommands(client, { devGuildId: env.devGuildId, logger, meta, force: true });
        }
    } catch (err) {
        logger.error(
            `❌ ${clearGuildId ? 'Failed to clear guild commands' : 'Failed to register commands'}:`,
            err.message
        );
        process.exitCode = 1;
    } finally {
        await client.destroy();
        db.close();
    }
});

client.login(env.discordToken).catch(err => {
    logger.error('❌ Login failed:', err.message);
    process.exit(1);
});
