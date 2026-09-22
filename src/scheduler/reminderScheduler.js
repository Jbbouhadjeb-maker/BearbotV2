const schedule = require('node-schedule');

const { DATE_REGEX, DAY_SHORT, DEFAULT_TZ, TIME_REGEX } = require('../config/constants');
const { getMention } = require('../domain/guildConfig');
const { buildMessage } = require('../domain/messages');
const { startDateParts, subtractLead, zonedTimeToUtc } = require('../lib/time');

// node-schedule based reminder jobs, moved verbatim from index.js.
// NOTE (plan Phase 3): these rules duplicate domain/schedule.js#nextFireAfter and will be
// replaced by a single next-fire scheduler built on that module.
function createReminderScheduler({ client, store, logger, onGuildChanged = async () => {} }) {
    const jobs = {};

    function clear(guildId) {
        if (!jobs[guildId]) return;
        jobs[guildId].forEach(j => j.job.cancel());
        jobs[guildId] = [];
    }

    function clearAll() {
        Object.keys(jobs).forEach(clear);
    }

    function jobsFor(guildId) {
        return jobs[guildId] || [];
    }

    function scheduleGuild(guildId, config) {
        if (!config || typeof config !== 'object') return;

        clear(guildId);
        jobs[guildId] = [];

        if (!config.channelId) {
            logger.info(`⏸️  [${guildId}] not scheduling — no channel set`);
            return;
        }

        const tz = config.timezone || DEFAULT_TZ;

        const send = msg => {
            client.channels
                .fetch(config.channelId)
                .then(c => {
                    logger.info(`📤 [${guildId}] sending to #${c.name || config.channelId}: ${msg}`);
                    return c.send(`${getMention(config)} ${msg}`);
                })
                .catch(err => logger.error(`❌ [${guildId}] failed to send message:`, err));
        };

        for (const ev of config.events || []) {
            if (ev.enabled === false) continue;
            if (!TIME_REGEX.test(ev.time)) {
                logger.warn(`⚠️  [${guildId}] skipping "${ev.name}" — invalid time ${ev.time}`);
                continue;
            }

            const [hour, minute] = ev.time.split(':').map(Number);
            const lead = Number(ev.lead) || 0;

            if (ev.type === 'daily') {
                const rm = subtractLead(hour, minute, lead);
                const rule = new schedule.RecurrenceRule();
                rule.hour = rm.hour;
                rule.minute = rm.minute;
                rule.tz = tz;

                const job = schedule.scheduleJob(rule, () => {
                    logger.info(`🔔 [${guildId}] "${ev.name}" (daily) firing`);
                    send(buildMessage(ev));
                });
                if (job) {
                    jobs[guildId].push({ ev, job });
                    logger.info(
                        `📅 [${guildId}] scheduled "${ev.name}" daily ${ev.time} (reminder ${rm.hour}:${String(rm.minute).padStart(2, '0')} ${tz})`
                    );
                }
            } else if (ev.type === 'weekly') {
                if (!ev.days || !ev.days.length) {
                    logger.warn(`⚠️  [${guildId}] skipping "${ev.name}" — weekly with no days`);
                    continue;
                }
                // Note: a large lead crossing midnight keeps the reminder on the selected
                // weekday rather than rolling to the previous day (fixed in Phase 3).
                const rm = subtractLead(hour, minute, lead);
                const rule = new schedule.RecurrenceRule();
                rule.dayOfWeek = ev.days.map(Number);
                rule.hour = rm.hour;
                rule.minute = rm.minute;
                rule.tz = tz;

                const job = schedule.scheduleJob(rule, () => {
                    logger.info(`🔔 [${guildId}] "${ev.name}" (weekly) firing`);
                    send(buildMessage(ev));
                });
                if (job) {
                    jobs[guildId].push({ ev, job });
                    logger.info(
                        `📅 [${guildId}] scheduled "${ev.name}" weekly ${ev.days.map(d => DAY_SHORT[d]).join('/')} ${ev.time} ${tz}`
                    );
                }
            } else if (ev.type === 'interval') {
                if (!config.startDate) {
                    logger.warn(`⚠️  [${guildId}] skipping "${ev.name}" — interval needs a start date`);
                    continue;
                }
                const intervalHours = Number(ev.intervalHours) || 48;
                const stepMs = intervalHours * 60 * 60 * 1000;
                const sp = startDateParts(config.startDate);

                let next = zonedTimeToUtc(sp.year, sp.month - 1, sp.day, hour, minute, tz);
                next = new Date(next.getTime() - lead * 60000); // reminder fires `lead` before
                while (next <= new Date()) {
                    next = new Date(next.getTime() + stepMs);
                }

                const job = schedule.scheduleJob(next, function () {
                    logger.info(`🔔 [${guildId}] "${ev.name}" (interval) firing`);
                    send(buildMessage(ev));
                    job.reschedule(new Date(Date.now() + stepMs));
                });
                if (job) {
                    jobs[guildId].push({ ev, job });
                    logger.info(
                        `📅 [${guildId}] scheduled "${ev.name}" every ${intervalHours}h @ ${ev.time} ${tz} — next: ${next.toISOString()}`
                    );
                }
            } else if (ev.type === 'once') {
                if (!ev.date || !DATE_REGEX.test(ev.date)) {
                    logger.warn(`⚠️  [${guildId}] skipping "${ev.name}" — one-time needs a valid date`);
                    continue;
                }
                const [y, mo, d] = ev.date.split('-').map(Number);
                let fire = zonedTimeToUtc(y, mo - 1, d, hour, minute, tz);
                fire = new Date(fire.getTime() - lead * 60000);
                if (fire <= new Date()) {
                    logger.warn(`⚠️  [${guildId}] skipping "${ev.name}" — one-time is in the past`);
                    continue;
                }

                const job = schedule.scheduleJob(fire, async () => {
                    logger.info(`🔔 [${guildId}] "${ev.name}" (one-time) firing`);
                    send(buildMessage(ev));
                    try {
                        // Auto-remove the event after it fires.
                        const gc = await store.load(guildId);
                        gc.events = (gc.events || []).filter(e => e.id !== ev.id);
                        await store.save(guildId, gc);
                        scheduleGuild(guildId, gc);
                        await onGuildChanged(guildId, gc);
                    } catch (err) {
                        logger.warn(`⚠️  [${guildId}] cleanup after one-time event failed:`, err.message);
                    }
                });
                if (job) {
                    jobs[guildId].push({ ev, job });
                    logger.info(
                        `📅 [${guildId}] scheduled "${ev.name}" once ${ev.date} ${ev.time} ${tz} — fires: ${fire.toISOString()}`
                    );
                }
            }
        }

        logger.info(`✅ [${guildId}] scheduled ${jobs[guildId].length} job(s)`);
    }

    return { schedule: scheduleGuild, clear, clearAll, jobsFor };
}

module.exports = { createReminderScheduler };
