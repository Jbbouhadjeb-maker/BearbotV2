require('dotenv').config({ quiet: true });

const { createApp } = require('./app');
const { loadEnv } = require('./config/env');
const { createLogger } = require('./lib/logger');

let env;
try {
    env = loadEnv();
} catch (err) {
    createLogger().error(`❌ ${err.message}`);
    process.exit(1);
}

const logger = createLogger({ level: env.logLevel, format: env.logFormat });
const app = createApp({ env, logger });

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
        await app.shutdown(signal);
        process.exit(0);
    });
}

process.on('unhandledRejection', reason => {
    logger.error('❌ Unhandled promise rejection:', reason);
});

process.on('uncaughtException', async err => {
    logger.error('❌ Uncaught exception:', err);
    await app.shutdown('uncaughtException');
    process.exit(1);
});

app.start().catch(err => {
    logger.error('❌ Login failed:', err.message);
    process.exit(1);
});
