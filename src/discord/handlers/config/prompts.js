const { MessageFlags } = require('discord.js');

const { MAX_SANCTUARY_BATTLES, TIME_REGEX } = require('../../../config/constants');
const { findPreset, summaryRows } = require('../../../domain/catalog');
const { dependentsOf, findEvent, isPrompt } = require('../../../domain/events');
const { rewardWindows } = require('../../../domain/messages');
const {
    buildAnnouncement,
    buildCountQuestion,
    buildNextPage,
    buildPromptMessage,
    buildPromptModal,
    inputLabel,
    isVariable,
    PER_MODAL
} = require('../../ui/prompt');
const { parseCustomId } = require('../../customId');
const { persistGuildConfig } = require('./persist');

const GONE = '⚠️ That form is no longer available — the event may have been removed.';

// Says what did NOT happen, which is the part a leader cannot see for themselves:
// without it, correcting an hour looks identical to an answer that failed to reach
// anyone. Worded to stay true on a server that never set a member channel.
const CORRECTED = {
    content: '✅ Times updated. This form was already answered, so members were not pinged again.',
    flags: MessageFlags.Ephemeral
};

// "HH:MM" plus some minutes, wrapping past midnight rather than overflowing —
// a battle at 23:50 puts its reward window at 00:20, which is a real time.
function shiftTime(time, minutes) {
    if (!minutes) return time;
    const [h, m] = time.split(':').map(Number);
    const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// The officer form for times only a leader knows, and only on the day.
//
// Permission is `ManageGuild` like the rest of the config surface. A server that
// wants its officers to answer gives them that permission; the alternative, a
// role check against `leaderRole`, would silently lock out an admin who had not
// set one.

async function loadPrompt(interaction, ctx) {
    const [, eventId] = parseCustomId(interaction.customId);
    const config = await ctx.guildConfigs.load(interaction.guildId);
    const prompt = findEvent(config, eventId);
    return { config, prompt: prompt && isPrompt(prompt) ? prompt : null };
}

// `pmt:<id>:<verb>` — the verb is the third segment, because a paged form carries
// the count and page after it.
const verb = (id, name) => id.startsWith('pmt:') && parseCustomId(id)[2] === name;
const paging = id => parseCustomId(id).slice(3).map(Number);

const routes = [
    {
        name: 'prompt-open',
        kind: 'button',
        match: id => verb(id, 'open'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const { config, prompt } = await loadPrompt(interaction, ctx);
            if (!prompt) return interaction.reply({ content: GONE, flags: MessageFlags.Ephemeral });

            // A variable form asks HOW MANY first: the count is what says which
            // battles are not running this week, and so what to stop chasing.
            if (isVariable(prompt)) {
                return interaction.reply(buildCountQuestion(prompt, MAX_SANCTUARY_BATTLES));
            }
            return interaction.showModal(buildPromptModal(prompt, config.events));
        }
    },
    {
        name: 'prompt-count',
        kind: 'button',
        match: id => verb(id, 'count'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const { config, prompt } = await loadPrompt(interaction, ctx);
            if (!prompt) return interaction.reply({ content: GONE, flags: MessageFlags.Ephemeral });

            const [count] = paging(interaction.customId);
            if (!Number.isInteger(count) || count < 1 || count > MAX_SANCTUARY_BATTLES) {
                return interaction.reply({
                    content: '❌ That is not a number I can use.',
                    flags: MessageFlags.Ephemeral
                });
            }

            // Written BEFORE the times, so a leader who picks 8 and abandons the
            // second page leaves three visibly outstanding rather than silently
            // missing.
            //
            // `quiet`, because the response to this interaction is a modal and a
            // modal cannot be deferred — it has to BE the first response, inside
            // Discord's three seconds. A panel edit in front of it has already cost
            // one form its submission. Both skipped steps are no-ops here: a count
            // changes no fire time, so nothing becomes newly postable, and the times
            // submitted in a moment persist in full.
            prompt.expectedCount = count;
            await persistGuildConfig(ctx, interaction.guildId, config, { quiet: true });

            return interaction.showModal(buildPromptModal(prompt, config.events, { count, page: 1 }));
        }
    },
    {
        name: 'prompt-page',
        kind: 'button',
        match: id => verb(id, 'page'),
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const { config, prompt } = await loadPrompt(interaction, ctx);
            if (!prompt) return interaction.reply({ content: GONE, flags: MessageFlags.Ephemeral });

            const [count, page] = paging(interaction.customId);
            return interaction.showModal(buildPromptModal(prompt, config.events, { count, page }));
        }
    },
    {
        name: 'prompt-set',
        kind: 'modal',
        match: id => verb(id, 'set'),
        permission: 'ManageGuild',
        // Saves, posts missed forms, edits the panel and announces to members — four
        // Discord round trips that used to run before this interaction was answered
        // at all, which is how a real submission died on the three-second limit.
        defer: 'update',
        async handle(interaction, ctx) {
            const { config, prompt } = await loadPrompt(interaction, ctx);
            if (!prompt) return interaction.followUp({ content: GONE, flags: MessageFlags.Ephemeral });

            const [count, page] = paging(interaction.customId);
            const result = await submitTimes(interaction, ctx, prompt, config, { count, page });

            if (result.invalid) return interaction.followUp(result.invalid);
            if (result.more) return interaction.followUp(result.more);

            // Rewrites the officer message in place, keeping its button so a
            // mistyped hour is corrected where it was entered. `editReply` after a
            // deferred update edits that same message, which `update` used to do.
            await interaction.editReply(buildPromptMessage(prompt, config.events, { setBy: result.setBy }));

            // After the officer has their confirmation, never before: their form
            // should not wait on an @everyone post to another channel.
            if (result.announce) return result.announce();
            return interaction.followUp(CORRECTED);
        }
    }
];

// Writes the times a modal just submitted, and everything that follows from them.
//
// THE one place a per-occurrence time is written, because there are now two ways in:
// the officer form, and a guided-setup step for a form whose day has already passed.
// Two copies of this would be two places to get the offsets, the reset, the "not
// running this week" rows and the reward summary wrong — and this phase has paid for
// that lesson twice already.
//
// Returns what the caller should do rather than replying itself: the form rewrites
// its own message, setup renders the next step. That is the only difference between
// them, so it is the only thing left outside.
//
// The member announcement is RETURNED rather than sent, for the same reason — but
// the choice of whether to send it stays here, where the before-and-after of the
// write is visible. The caller only picks the moment, which has to be after it has
// answered the interaction.
async function submitTimes(interaction, ctx, prompt, config, { count, page = 1, inSetup = false } = {}) {
    const asking = Number.isInteger(count) ? count : (prompt.collects || []).length;
    const onThisPage = (prompt.collects || []).slice(0, asking).slice((page - 1) * PER_MODAL, page * PER_MODAL);

    const entered = [];
    const invalid = [];

    for (const key of onThisPage) {
        const raw = interaction.fields.getTextInputValue(key).trim();
        if (!TIME_REGEX.test(raw)) {
            invalid.push(`${inputLabel(prompt.presetKey, key)}: \`${raw || 'blank'}\``);
            continue;
        }
        entered.push({ key, time: raw });
    }

    // All or nothing, per page: half-setting the legion times would schedule one
    // battle and leave the other dormant, which is worse than neither. The count
    // already said how many are coming, so a blank is a mistake.
    if (invalid.length) {
        return {
            invalid: {
                content: `❌ Use 24h \`HH:MM\` in UTC.\n${invalid.join('\n')}`,
                flags: MessageFlags.Ephemeral
            }
        };
    }

    const setBy = interaction.user?.username ?? null;
    const dependents = dependentsOf(prompt, config.events);

    // Whether this submission moves anything, read BEFORE the loop below writes —
    // afterwards every submission looks alike.
    //
    // A re-submit of identical times says nothing members do not already know, which
    // is exactly what a leader does when the confirmation for their first submission
    // goes missing. A CHANGED hour is the opposite: members have been told 20:00 and
    // the battle is now at 19:00, so staying quiet would leave them an hour late.
    //
    // An unconfirmed phase counts as moved, which covers a first answer and a count
    // raised to bring more battles in.
    const changed = entered.some(({ key, time }) =>
        dependents
            .filter(d => d.timeSource === key)
            .some(d => !d.timeConfirmed || d.time !== shiftTime(time, d.timeOffset))
    );

    for (const { key, time } of entered) {
        for (const dep of dependents.filter(d => d.timeSource === key)) {
            // Some phases run a fixed distance from the answer rather than at it.
            // Resolved here, once, so the stored time is the real instant and the
            // scheduler never has to consult one event to find out when another is.
            dep.time = shiftTime(time, dep.timeOffset);
            dep.timeConfirmed = true;
            dep.enabled = true;
            dep.timeSetBy = setBy;
        }
    }

    // More pages to come. The times just entered are already saved, so abandoning
    // here loses nothing that was typed.
    if (page * PER_MODAL < asking) {
        await persistGuildConfig(ctx, interaction.guildId, config);
        return { more: buildNextPage(prompt, { count: asking, page, inSetup }), setBy };
    }

    finalise(prompt, config, asking, setBy);
    await persistGuildConfig(ctx, interaction.guildId, config);

    // Members are told straight away — that immediacy is the point of asking on the
    // day rather than waiting for a scheduled reminder. Handed back unsent so the
    // caller can answer the interaction first.
    //
    // A form asked over several pages cannot tell, by the last one, whether an
    // EARLIER page moved a time: that page saved and returned, so the before-state
    // is gone. Rather than carry it, this errs towards telling members — a ping they
    // did not need beats a battle they turn up late for.
    const worthSaying = changed || asking > PER_MODAL;
    return { setBy, announce: worthSaying ? () => announce(interaction, ctx, config, prompt) : null };
}

// Everything that follows from having all the answers.
//
// Two things the catalog cannot state as a fixed time, both worked out here so the
// stored row is the real instant and the real wording — the same rule the offsets
// above follow.
function finalise(prompt, config, asking, setBy) {
    const dependents = dependentsOf(prompt, config.events);
    const asked = (prompt.collects || []).slice(0, asking);
    const spare = (prompt.collects || []).slice(asking);

    // Battles this week is not running. Switched off and left unconfirmed, so
    // nothing fires at the placeholder hour and nothing chases a time for them.
    for (const dep of dependents.filter(d => spare.includes(d.timeSource))) {
        Object.assign(dep, { timeConfirmed: false, enabled: false, timeSetBy: null });
    }

    const times = asked
        .map(key => dependents.find(d => d.timeSource === key))
        .filter(dep => dep?.timeConfirmed)
        .map(dep => dep.time);
    if (!times.length) return;

    // The reward window: one message after the LAST battle, listing how long is
    // left on each. Eight battles would otherwise be eight officer pings, and only
    // a summary can state every window at once.
    for (const row of summaryRows(prompt, config.events)) {
        const hours = (windowDays(row) || 1) * 24;
        const offset = row.timeOffset ?? 0;

        row.time = shiftTime(
            times.reduce((a, b) => (a > b ? a : b)),
            offset
        );
        row.message = `${baseAction(row)} ${rewardWindows(times, { hours, offset }).join(' · ')}`;
        row.timeConfirmed = true;
        row.enabled = true;
        row.timeSetBy = setBy;
        // No lead, and this is load-bearing rather than taste: the hours in the
        // message are worked out for the instant the window opens, so a lead would
        // send it early and every figure would be wrong by exactly that much. A
        // window that has just opened also has nothing to warn about.
        row.leadOverride = 0;
    }
}

// How long the window lasts, and what the catalog wants said about it — both read
// back from the catalog rather than stored, because they are facts about the event
// rather than about one server's copy.
const windowDays = row => findPreset(row.presetKey)?.phases?.find(p => p.key === row.phaseKey)?.duration_days ?? 1;
const baseAction = row => findPreset(row.presetKey)?.phases?.find(p => p.key === row.phaseKey)?.action ?? '';

async function announce(interaction, ctx, config, prompt) {
    // Nowhere to announce to. The times are still saved and the battles still
    // scheduled; the server just has not told the bot where members live.
    if (!config.channelId || !ctx.client) return;
    try {
        const channel = await ctx.client.channels.fetch(config.channelId);
        const mention = config.mentionRole ? `<@&${config.mentionRole}>` : '@everyone';
        await channel.send(buildAnnouncement(prompt, config.events, mention));
    } catch (err) {
        // The times are saved and the battles scheduled either way; say what
        // failed rather than pretending the whole thing did.
        ctx.logger?.error(`❌ [${interaction.guildId}] could not announce "${prompt.name}":`, err);
        ctx.ops?.error(`Could not announce "${prompt.name}" in guild ${interaction.guildId}: ${err.message}`);
    }
}

module.exports = { routes, submitTimes };
