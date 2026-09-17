const schedule = require('node-schedule');

const { buildNewCodeEmbed } = require('../discord/ui/giftcodes');

// Periodically scans gift-code sources and optionally announces new codes.
function createGiftCodeScanner({ client, manager, sources, settings, logger }) {
    let job = null;

    async function notify(newCodes) {
        if (!settings.notificationChannelId) return;
        try {
            const channel = await client.channels.fetch(settings.notificationChannelId);
            if (channel && channel.isTextBased()) {
                for (const codeData of newCodes) {
                    await channel.send({ embeds: [buildNewCodeEmbed(codeData)] });
                }
            }
        } catch (err) {
            logger.warn(`⚠️  Failed to send gift code notification: ${err.message}`);
        }
    }

    async function scanOnce() {
        logger.info('🔎 Scanning for new Kingshot gift codes...');
        const newCodes = await manager.scanSources(sources);
        if (newCodes.length > 0) {
            logger.info(`🎁 Found ${newCodes.length} new gift code(s)`);
            await notify(newCodes);
        }
        return newCodes;
    }

    async function start() {
        if (job) {
            logger.warn('⚠️  Gift code scanner already running');
            return;
        }
        if (!settings.enabled) {
            logger.info('⏸️  Gift code scanner disabled');
            return;
        }

        const rule = new schedule.RecurrenceRule();
        rule.minute = new schedule.Range(0, 59, settings.scanIntervalMinutes);
        job = schedule.scheduleJob(rule, async () => {
            try {
                await scanOnce();
            } catch (err) {
                logger.error(`❌ Gift code scan error: ${err.message}`);
            }
        });

        // Run the scan immediately on startup (no notifications, matching previous behaviour)
        try {
            logger.info('🔎 Running initial gift code scan...');
            const initialCodes = await manager.scanSources(sources);
            if (initialCodes.length > 0) {
                logger.info(`🎁 Initial scan found ${initialCodes.length} gift code(s)`);
            }
        } catch (err) {
            logger.warn(`⚠️  Initial scan error: ${err.message}`);
        }

        logger.info(`🎁 Gift code scanner started (every ${settings.scanIntervalMinutes} minutes)`);
    }

    function stop() {
        if (job) {
            job.cancel();
            job = null;
            logger.info('⏹️  Gift code scanner stopped');
        }
    }

    return { start, stop, scanOnce, isRunning: () => job !== null };
}

module.exports = { createGiftCodeScanner };
