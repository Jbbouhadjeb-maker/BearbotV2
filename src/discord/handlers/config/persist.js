// Save + reschedule + refresh the main panel after a config change.
//
// Catching up on missed forms belongs here rather than on a timer: a form only
// becomes postable when something changes — a channel is set, a rotation week is
// answered — and this is the one path every config change goes through. A server
// that finishes setup on the Thursday of a rotation week gets that week's forms
// straight away, instead of being told for the next four weeks that it is waiting
// on a time it was never asked for.
//
// Before the panel refresh, so the screen an admin sees next is already true.
// Failing here must not lose their setting: the save has happened, and the next
// config change or restart tries again.
//
// `quiet` saves and reschedules but skips the two steps that talk to Discord.
// For a handler that answers with `showModal` that is the difference between
// working and not: a modal has to BE the first response, so it cannot be deferred,
// and anything slow in front of it spends Discord's three-second budget. Only safe
// where both skipped steps are genuinely no-ops for the write in hand — see the
// count step in handlers/config/prompts.js for the one caller and its reasoning.
async function persistGuildConfig(ctx, guildId, config, { quiet = false } = {}) {
    await ctx.guildConfigs.save(guildId, config);
    ctx.scheduler.schedule(guildId, config);
    if (quiet) return;

    try {
        await ctx.scheduler.catchUpPrompts?.(guildId, config);
    } catch (err) {
        ctx.logger?.warn?.(`⚠️  [${guildId}] could not post missed forms after a config change:`, err.message);
    }

    await ctx.panels.refresh(guildId, config);
}

module.exports = { persistGuildConfig };
