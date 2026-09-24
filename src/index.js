require('dotenv').config({ quiet: true });

const { createApp } = require('./app');
const { loadEnv } = require('./config/env');
const { createLogger } = require('./lib/logger');
const { createOps, silentOps } = require('./lib/ops');
const { openDb } = require('./storage/db');
const { importJsonIfNeeded } = require('./storage/importJson');

let env;
try {
    env = loadEnv();
} catch (err) {
    createLogger().error(`❌ ${err.message}`);
    process.exit(1);
}

const logger = createLogger({ level: env.logLevel, format: env.logFormat });

const db = openDb(env.databasePath, { logger });

// Crashes are the alerts that matter most, so the reporter is built here rather
// than inside the app — it must survive a failure to construct anything else.
const ops = env.opsWebhookUrl ? createOps({ webhookUrl: env.opsWebhookUrl, logger }) : silentOps;

const app = createApp({ env, logger, db, ops });

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
        await app.shutdown(signal);
        process.exit(0);
    });
}

process.on('unhandledRejection', reason => {
    logger.error('❌ Unhandled promise rejection:', reason);
    ops.error(`Unhandled promise rejection: ${reason?.message || reason}`);
});

process.on('uncaughtException', async err => {
    logger.error('❌ Uncaught exception:', err);
    ops.error(`Uncaught exception: ${err.message}`);
    await ops.flush(); // post before the process goes away
    await app.shutdown('uncaughtException');
    process.exit(1);
});

// The one-time JSON import runs before the bot logs in, so the first ready event
// already sees the imported guilds.
async function main() {
    await importJsonIfNeeded(db, { logger });
    await app.start();
}

main().catch(async err => {
    logger.error('❌ Startup failed:', err.message);
    ops.error(`Startup failed: ${err.message}`);
    await ops.flush();
    process.exit(1);
});
