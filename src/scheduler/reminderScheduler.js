const { TIME_REGEX } = require('../config/constants');
const { getMention } = require('../domain/guildConfig');
const { buildMessage } = require('../domain/messages');
const { firesInRange, nextFireAfter } = require('../domain/schedule');
const { silentOps } = require('../lib/ops');

const DEFAULTS = {
    tickSeconds: 30, // a reminder lands within one tick of its minute
    concurrency: 5, // sends in flight at once, so a shared 12:00 does not burst
    missedLookbackHours: 24, // how far back a restart looks for what it missed
    pruneAfterDays: 30
};

// One timer for the whole bot.
//
// Every tick asks domain/schedule.js what came due since the last tick, which
// makes that module the single source of scheduling truth (it already backs
// /today). Fires are computed from each event's anchor, never from the previous
// fire, so nothing drifts; and each one is claimed in `fires` before sending, so
// a crash mid-batch cannot produce a duplicate.
//
// Reminders missed while the process was down are reported, never re-sent: a
// reminder that says "in 10 minutes" about something that already happened is
// worse than silence.
function createReminderScheduler({
    client,
    store,
    logger,
    fires = null,
    ops = silentOps,
    clock = () => new Date(),
    tickSeconds = DEFAULTS.tickSeconds,
    concurrency = DEFAULTS.concurrency,
    missedLookbackHours = DEFAULTS.missedLookbackHours,
    onGuildChanged = async () => {}
}) {
    const configs = new Map();
    let lastTick = null;
    let timer = null;
    let ticking = false;

    // An event the scheduler could actually fire: enabled, valid time, and with
    // whatever its type needs (an anchor for intervals, a future date for one-offs).
    function schedulable(config) {
        if (!config?.channelId) return [];
        return (config.events || []).filter(
            ev => ev.enabled !== false && TIME_REGEX.test(ev.time || '') && nextFireAfter(ev, config, clock()) !== null
        );
    }

    function schedule(guildId, config) {
        if (!config || typeof config !== 'object') return;
        configs.set(guildId, config);
        if (!config.channelId) {
            logger.info(`⏸️  [${guildId}] not scheduling — no channel set`);
            return;
        }
        logger.info(`📅 [${guildId}] tracking ${schedulable(config).length} event(s)`);
    }

    function clear(guildId) {
        configs.delete(guildId);
    }

    function clearAll() {
        configs.clear();
    }

    // What this guild currently has scheduled — used by the panel and the tests.
    function jobsFor(guildId) {
        const config = configs.get(guildId);
        return config ? schedulable(config).map(ev => ({ ev })) : [];
    }

    async function send(guildId, config, ev) {
        const channel = await client.channels.fetch(config.channelId);
        logger.info(`📤 [${guildId}] sending to #${channel?.name || config.channelId}: ${ev.name}`);
        await channel.send(`${getMention(config)} ${buildMessage(ev)}`);
    }

    // Bounded fan-out: a shared 12:00 across many guilds drains steadily instead
    // of hitting Discord's global rate limit in one instant.
    async function runBounded(tasks) {
        const queue = [...tasks];
        const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
            while (queue.length) await queue.shift()();
        });
        await Promise.all(workers);
    }

    // Claiming is what makes a send happen at most once. Without a store (tests
    // that only check delivery) everything is treated as unclaimed.
    async function claim(eventId, at, status) {
        if (!fires) return true;
        return fires.claim(eventId, at, status);
    }

    // Everything due in (from, to], across every tracked guild.
    function dueBetween(from, to) {
        const due = [];
        for (const [guildId, config] of configs) {
            if (!config.channelId) continue;
            for (const ev of config.events || []) {
                const instants = firesInRange(ev, config, new Date(from.getTime() + 1), new Date(to.getTime() + 1));
                for (const when of instants) due.push({ guildId, config, ev, when });
            }
        }
        return due.sort((a, b) => a.when - b.when);
    }

    async function tick() {
        if (ticking) return; // a slow tick must not overlap the next one
        ticking = true;
        try {
            const now = clock();
            const from = lastTick ?? now;
            const due = dueBetween(from, now);
            lastTick = now;
            if (!due.length) return;

            const tasks = due.map(({ guildId, config, ev, when }) => async () => {
                if (!(await claim(ev.id, when, 'sent'))) return; // already handled
                try {
                    await send(guildId, config, ev);
                    if (ev.type === 'once') await removeOneTime(guildId, ev.id);
                } catch (err) {
                    logger.error(`❌ [${guildId}] failed to send "${ev.name}":`, err);
                    ops.error(`Failed to send "${ev.name}" in guild ${guildId}: ${err.message}`);
                }
            });
            await runBounded(tasks);
        } catch (err) {
            logger.error('❌ scheduler tick failed:', err);
            ops.error(`Scheduler tick failed: ${err.message}`);
        } finally {
            ticking = false;
        }
    }

    async function removeOneTime(guildId, eventId) {
        try {
            const config = await store.load(guildId);
            config.events = (config.events || []).filter(e => e.id !== eventId);
            await store.save(guildId, config);
            configs.set(guildId, config);
            await onGuildChanged(guildId, config);
        } catch (err) {
            logger.warn(`⚠️  [${guildId}] cleanup after one-time event failed:`, err.message);
        }
    }

    // On boot: say what was missed. Each is claimed as 'missed' so a restart
    // loop cannot announce the same ones over and over.
    async function reportMissed() {
        const now = clock();
        const since = new Date(now.getTime() - missedLookbackHours * 3600 * 1000);

        let reported = 0;
        for (const { guildId, ev, when } of dueBetween(since, now)) {
            if (await claim(ev.id, when, 'missed')) {
                reported += 1;
                logger.warn(`⚠️  [${guildId}] missed "${ev.name}" due ${when.toISOString()} — not re-sent`);
            }
        }
        if (reported) ops.warn(`${reported} reminder(s) came due while the bot was down and were not sent.`);
        return reported;
    }

    // One-time events whose date has passed can never fire again. Leaving them
    // warns on every boot forever and wastes one of the guild's 25 event slots.
    async function removeStaleOneTimes() {
        const now = clock();
        let removed = 0;
        for (const [guildId, config] of [...configs]) {
            const stale = (config.events || []).filter(
                ev => ev.type === 'once' && ev.date && nextFireAfter(ev, config, now) === null
            );
            for (const ev of stale) {
                logger.warn(`🗑️  [${guildId}] removing "${ev.name}" — its one-time date has passed`);
                await removeOneTime(guildId, ev.id);
                removed += 1;
            }
        }
        if (removed) ops.warn(`${removed} one-time event(s) whose date had passed were removed.`);
        return removed;
    }

    // Called once the guilds have been loaded.
    async function start() {
        if (timer) return;
        await reportMissed();
        await removeStaleOneTimes();
        if (fires) {
            const cutoff = new Date(clock().getTime() - DEFAULTS.pruneAfterDays * 86400 * 1000);
            const pruned = await fires.prune(cutoff);
            if (pruned) logger.info(`🧹 Pruned ${pruned} old reminder record(s)`);
        }

        lastTick = clock();
        timer = setInterval(() => {
            tick().catch(err => logger.error('❌ scheduler tick failed:', err));
        }, tickSeconds * 1000);
        timer.unref?.();
        logger.info(`⏱️  Reminder scheduler started (tick every ${tickSeconds}s)`);
    }

    function stop() {
        if (!timer) return;
        clearInterval(timer);
        timer = null;
        logger.info('⏹️  Reminder scheduler stopped');
    }

    return { schedule, clear, clearAll, jobsFor, start, stop, tick, reportMissed, removeStaleOneTimes };
}

module.exports = { createReminderScheduler, SCHEDULER_DEFAULTS: DEFAULTS };
