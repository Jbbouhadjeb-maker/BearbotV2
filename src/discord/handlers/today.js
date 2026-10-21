const { buildTodayList } = require('../ui/today');

// Whether the caller holds the leaders role, so their own tasks are included.
//
// Reads both member shapes: discord.js gives a GuildMember when the member is
// cached and the raw interaction payload otherwise, and the raw one carries roles
// as a plain array of ids.
function callerIsLeader(interaction, config) {
    if (!config.leaderRole) return false;
    const roles = interaction.member?.roles;
    if (!roles) return false;
    return Array.isArray(roles) ? roles.includes(config.leaderRole) : Boolean(roles.cache?.has?.(config.leaderRole));
}

function createTodayRoutes({ clock = () => new Date() } = {}) {
    return [
        {
            name: 'today',
            kind: 'command',
            match: 'today',
            permission: null, // read-only, open to everyone
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(
                    buildTodayList(config, clock(), { isLeader: callerIsLeader(interaction, config) })
                );
            }
        }
    ];
}

module.exports = { createTodayRoutes };
