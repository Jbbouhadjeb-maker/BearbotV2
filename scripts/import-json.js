#!/usr/bin/env node
// Imports config.json + data/*.json into SQLite. Normally this runs by itself on the
// first start; use this script to preview it (--dry-run) or to re-run it by hand.
require('dotenv').config({ quiet: true });

const { loadEnv } = require('../src/config/env');
const { createLogger } = require('../src/lib/logger');
const { openDb } = require('../src/storage/db');
const { importJson } = require('../src/storage/importJson');

const dryRun = process.argv.includes('--dry-run');
const logger = createLogger();

let env;
try {
    env = loadEnv();
} catch {
    // The token isn't needed here, only the database path.
    env = { databasePath: process.env.DATABASE_PATH || './data/bearbot.db' };
}

const db = openDb(env.databasePath, { logger });

importJson(db, { logger, dryRun })
    .then(counts => {
        logger.info(
            `${dryRun ? '🔍 [dry run] would import' : '📥 Imported'}: ` +
                `${counts.guilds} guild(s), ${counts.events} event(s), ${counts.accounts} account(s), ` +
                `${counts.giftCodes} gift code(s), ${counts.redeemAttempts} redeem attempt(s)`
        );
        for (const skipped of counts.skipped) logger.warn(`⚠️  Skipped ${skipped}`);
        db.close();
    })
    .catch(err => {
        logger.error('❌ Import failed:', err.message);
        db.close();
        process.exit(1);
    });
