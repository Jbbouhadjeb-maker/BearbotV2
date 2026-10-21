const { DEFAULT_DIGEST_TIMES, TIME_REGEX } = require('../config/constants');
const { buildDigest } = require('../discord/ui/digest');
const { buildPromptMessage } = require('../discord/ui/prompt');
const { inputScope } = require('../domain/catalog');
const { openQuestions, pingingTime } = require('../domain/digest');
const { dependentsOf, isPrompt } = require('../domain/events');
const { getMention } = require('../domain/guildConfig');
const { buildMessage } = require('../domain/messages');
const { setupSteps } = require('../domain/setup');
const { firesInRange, nextFireAfter } = require('../domain/schedule');
const { silentOps } = require('../lib/ops');

const DEFAULTS = {
    tickSeconds: 30, // a reminder lands within one tick of its minute
    concurrency: 5, // sends in flight at once, so a shared 12:00 does not burst
    missedLookbackHours: 24, // how far back a restart looks for what it missed
    pruneAfterDays: 30
};

// A UTC "HH:MM", for comparing an instant against a configured summary time.
const hhmm = at => `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;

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

    // Where a phase goes, and who it pings. A leader phase lands in the officer
    // channel; a server with none configured gets it in the usual place rather
    // than not at all.
    function routeFor(config, ev) {
        const leaders = ev.audience === 'leaders';
        return {
            channelId: (leaders && config.leaderChannelId) || config.channelId,
            mention: leaders && config.leaderRole ? `<@&${config.leaderRole}>` : getMention(config)
        };
    }

    // True when something was actually sent. False only for a form with nothing
    // left to ask, which the caller records as `skipped` rather than as a delivery.
    async function send(guildId, config, ev) {
        if (isPrompt(ev)) return sendPrompt(guildId, config, ev);

        const { channelId, mention } = routeFor(config, ev);
        const channel = await client.channels.fetch(channelId);
        logger.info(`📤 [${guildId}] sending to #${channel?.name || channelId}: ${ev.name}`);
        await channel.send(`${mention} ${buildMessage(ev)}`);
        return true;
    }

    // A form, not a statement.
    //
    // Clearing the dependents first is what makes a per-occurrence time safe to
    // keep on the row: this cycle starts with no answer, so last cycle's hour
    // can never fire. If leaders never answer, those phases simply stay dormant
    // and nothing is sent at a time nobody chose.
    //
    // Returns false when there is nothing left to ask, so the tick records the fire
    // as `skipped` rather than as a delivery — the same shape `sendDigest` uses for
    // a day with nothing to say. That is what lets a form for a time the alliance
    // sets ONCE stop coming back: Viking's hour does not change week to week, so
    // once it is in, its form has no question to put.
    async function sendPrompt(guildId, config, ev) {
        const cleared = await resetDependents(guildId, ev);
        const fresh = configs.get(guildId) ?? config;

        const outstanding = dependentsOf(ev, fresh.events).filter(dep => dep.timeConfirmed === false);
        if (!outstanding.length) {
            logger.info(`🤫 [${guildId}] not asking for "${ev.name}" — every time it collects is already set`);
            return false;
        }

        const { channelId, mention } = routeFor(fresh, ev);
        const channel = await client.channels.fetch(channelId);
        logger.info(`📝 [${guildId}] asking #${channel?.name || channelId} for ${cleared} time(s): ${ev.name}`);
        await channel.send(buildPromptMessage(ev, fresh.events, { mention }));
        return true;
    }

    // Puts every phase this form times back to "waiting", ready for the answer.
    //
    // Only the per-occurrence ones. A time the alliance supplies once — Viking's —
    // is the same every occurrence, so clearing it would wipe a good answer every
    // fortnight and leave the hunt silent for anyone who did not re-answer the form.
    async function resetDependents(guildId, prompt) {
        try {
            const config = await store.load(guildId);
            const dependents = dependentsOf(prompt, config.events).filter(
                dep => inputScope(dep.presetKey, dep.timeSource) === 'per_occurrence'
            );
            if (!dependents.length) return 0;

            for (const dep of dependents) {
                dep.timeConfirmed = false;
                dep.enabled = false;
                dep.timeSetBy = null;
            }
            await store.save(guildId, config);
            configs.set(guildId, config);
            await onGuildChanged(guildId, config);
            return dependents.length;
        } catch (err) {
            // Better to post the form and let leaders answer than to abandon the
            // occurrence — but say so, because a failed reset means last cycle's
            // time is still armed.
            logger.error(`❌ [${guildId}] could not reset "${prompt.name}" dependents:`, err);
            ops.error(`Could not clear last cycle's times for "${prompt.name}" in guild ${guildId}: ${err.message}`);
            return 0;
        }
    }

    // Posts a form that was due and never went out.
    //
    // A server set up on the Thursday of a rotation week had already missed that
    // week's forms — they came due while the guild had no channel, so `dueBetween`
    // skipped it and nothing was sent. Six battles then fired with no time, and
    // there was no way to supply one: the officer digest said "waiting on a time"
    // every morning with nothing on screen to answer, and the next form was up to
    // four weeks out.
    //
    // THIS IS A DELIBERATE EXCEPTION TO "NEVER SEND LATE", and the distinction is
    // the whole justification. A reminder that arrives late lies about its timing —
    // "in 10 minutes" about something an hour gone — so it is never re-sent. A
    // question asked late is still answerable, and `openQuestions` closes it the
    // moment the event it times has passed, so a form is never posted about
    // something nobody can act on.
    //
    // Claimed against the instant the form was ORIGINALLY due, so a form that went
    // out normally has a row already and this does nothing. That makes it safe to
    // call as often as we like — one form per occurrence, never two.
    async function catchUpPrompts(guildId, config = configs.get(guildId)) {
        if (!config?.channelId) return 0;

        // Not while the guided setup still has to settle WHERE things go.
        //
        // The catch-up runs on every config change, so it used to fire on STEP ONE —
        // picking the reminder channel. There is no officer channel that early, so
        // three officer forms were posted into the general channel, pinging everyone,
        // while the admin was still on step two.
        //
        // The form steps themselves are excluded from that test, and this is the
        // subtle part: an overdue question IS a setup step now, so holding on every
        // outstanding step would mean the form was never posted at all — leaving
        // `/setup`, and therefore a ManageGuild admin, as the only way to answer it.
        // Officers would lose the form in their own channel, which is the whole
        // point of a form. So both routes stay open and whoever gets there first
        // closes the question for the other.
        if (setupSteps(config, clock()).some(step => step.kind !== 'form')) return 0;

        const now = clock();
        let posted = 0;

        for (const { form, dueAt } of openQuestions(config.events, config, now)) {
            if (!dueAt || dueAt > now) continue; // not yet due; the normal tick will send it
            if (!(await claim(form.id, dueAt, 'sent'))) continue; // already posted, or already tried

            try {
                if (await sendPrompt(guildId, configs.get(guildId) ?? config, form)) {
                    posted += 1;
                    logger.info(`📬 [${guildId}] posted "${form.name}", which was due ${dueAt.toISOString()}`);
                } else {
                    await record(form.id, dueAt, 'skipped');
                }
            } catch (err) {
                await record(form.id, dueAt, 'failed');
                logger.error(`❌ [${guildId}] could not post the missed form "${form.name}":`, err);
                ops.error(`Could not post the missed form "${form.name}" in guild ${guildId}: ${err.message}`);
            }
        }

        return posted;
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

    // What became of a fire the claim already reserved.
    //
    // The claim has to happen first, or a crash mid-batch repeats a ping — so the
    // row exists before the outcome does, and this is the correction. It never
    // releases the claim: a failed reminder is not retried, for the same reason a
    // missed one is not.
    //
    // A failure here is logged and swallowed. The delivery is already decided by
    // this point, and losing the bot over bookkeeping would be the worse bug.
    async function record(eventId, at, status) {
        if (!fires?.setStatus) return;
        try {
            await fires.setStatus(eventId, at, status);
        } catch (err) {
            logger.warn(`⚠️  could not record "${eventId}" as ${status}:`, err.message);
        }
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

    // The digests due in (from, to].
    //
    // A digest time is scheduled by running a throwaway daily event through the
    // same rules everything else uses, so there is no second notion of "when" in
    // the codebase to drift out of step.
    function digestsDue(from, to) {
        const due = [];
        for (const [guildId, config] of configs) {
            if (!config.channelId || config.digestEnabled === false) continue;

            // Officer work gets its own digest only where there is somewhere to
            // put it; otherwise it rides along in the member one, marked.
            const audiences = config.leaderChannelId ? ['everyone', 'leaders'] : ['everyone'];

            for (const time of config.digestTimes ?? DEFAULT_DIGEST_TIMES) {
                if (!TIME_REGEX.test(time)) continue;
                const probe = { id: `digest:${time}`, type: 'daily', time, lead: 0, leadOverride: 0, enabled: true };
                const instants = firesInRange(probe, config, new Date(from.getTime() + 1), new Date(to.getTime() + 1));
                for (const when of instants) {
                    for (const audience of audiences) due.push({ guildId, config, when, audience });
                }
            }
        }
        return due.sort((a, b) => a.when - b.when);
    }

    async function sendDigest(guildId, config, audience, when) {
        // Same routing as any other phase: the officer digest pings the leaders
        // role in their channel, the member one pings whatever members are
        // pinged by. Sharing routeFor is what keeps the two from drifting.
        const { channelId, mention } = routeFor(config, { audience });

        // Only one summary a day carries the mention — the last one landing
        // before the day's first event. The rest post quietly and stay readable
        // in the channel; three pings a day is how a channel gets muted.
        const pings = hhmm(when) === pingingTime(config.events, config, when);

        const payload = buildDigest({
            events: config.events,
            config,
            now: clock(),
            audience,
            mention: pings ? mention : '',
            // No officer channel, so member digest carries the leader items too.
            leaderFallback: audience === 'everyone' && !config.leaderChannelId
        });
        // Nothing happening. Saying so three times a day is how a channel teaches
        // people to stop reading it.
        if (!payload) return false;

        const channel = await client.channels.fetch(channelId);
        logger.info(`📤 [${guildId}] ${audience} digest to #${channel?.name || channelId}`);
        await channel.send(payload);
        return true;
    }

    async function tick() {
        if (ticking) return; // a slow tick must not overlap the next one
        ticking = true;
        try {
            const now = clock();
            const from = lastTick ?? now;
            const due = dueBetween(from, now);
            const digests = digestsDue(from, now);
            lastTick = now;
            if (!due.length && !digests.length) return;

            const digestTasks = digests.map(({ guildId, config, when, audience }) => async () => {
                const id = `digest:${audience}`;
                if (!(await claim(id, when, 'sent'))) return;
                try {
                    // False means there was nothing worth saying, which is a
                    // deliberate silence rather than a delivery.
                    if (!(await sendDigest(guildId, config, audience, when))) {
                        await record(id, when, 'skipped');
                    }
                } catch (err) {
                    await record(id, when, 'failed');
                    logger.error(`❌ [${guildId}] failed to send the ${audience} digest:`, err);
                    ops.error(`Failed to send the ${audience} digest in guild ${guildId}: ${err.message}`);
                }
            });

            const tasks = due.map(({ guildId, config, ev, when }) => async () => {
                if (!(await claim(ev.id, when, 'sent'))) return; // already handled
                try {
                    // False means a form with nothing left to ask — the time it
                    // collects is already set and does not change week to week.
                    if (!(await send(guildId, config, ev))) await record(ev.id, when, 'skipped');
                    if (ev.type === 'once') await removeOneTime(guildId, ev.id);
                } catch (err) {
                    await record(ev.id, when, 'failed');
                    logger.error(`❌ [${guildId}] failed to send "${ev.name}":`, err);
                    ops.error(`Failed to send "${ev.name}" in guild ${guildId}: ${err.message}`);
                }
            });
            await runBounded([...tasks, ...digestTasks]);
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
        await catchUpAllPrompts();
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

    // On boot, across every guild: a form owed while the bot was down, or one owed
    // since before the server was configured at all.
    async function catchUpAllPrompts() {
        let posted = 0;
        for (const [guildId, config] of [...configs]) {
            try {
                posted += await catchUpPrompts(guildId, config);
            } catch (err) {
                logger.error(`❌ [${guildId}] catching up on missed forms failed:`, err);
            }
        }
        if (posted) ops.info(`${posted} officer form(s) that had been missed were posted.`);
        return posted;
    }

    function stop() {
        if (!timer) return;
        clearInterval(timer);
        timer = null;
        logger.info('⏹️  Reminder scheduler stopped');
    }

    return {
        schedule,
        clear,
        clearAll,
        jobsFor,
        start,
        stop,
        tick,
        reportMissed,
        removeStaleOneTimes,
        catchUpPrompts,
        catchUpAllPrompts
    };
}

module.exports = { createReminderScheduler, SCHEDULER_DEFAULTS: DEFAULTS };
