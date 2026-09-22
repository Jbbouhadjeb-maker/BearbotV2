// Save + reschedule + refresh the main panel after a config change.
async function persistGuildConfig(ctx, guildId, config) {
    await ctx.guildConfigs.save(guildId, config);
    ctx.scheduler.schedule(guildId, config);
    await ctx.panels.refresh(guildId, config);
}

module.exports = { persistGuildConfig };
