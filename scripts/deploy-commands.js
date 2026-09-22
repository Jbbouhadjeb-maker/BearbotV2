#!/usr/bin/env node
// Forces a slash-command re-registration, bypassing the stored definitions hash.
// Useful after a failed deploy or when Discord's copy has drifted.
require('dotenv').config({ quiet: true });

const { Client, Events, GatewayIntentBits } = require('discord.js');

const { loadEnv } = require('../src/config/env');
const { syncCommands } = require('../src/discord/commands/sync');
const { createLogger } = require('../src/lib/logger');
const { openDb } = require('../src/storage/db');
const { createMetaRepo } = require('../src/storage/repos/meta');

const logger = createLogger();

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
    try {
        await syncCommands(client, { devGuildId: env.devGuildId, logger, meta: createMetaRepo(db), force: true });
    } catch (err) {
        logger.error('❌ Failed to register commands:', err.message);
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
