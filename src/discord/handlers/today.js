const { buildTodayList } = require('../ui/today');

function createTodayRoutes({ clock = () => new Date() } = {}) {
    return [
        {
            name: 'today',
            kind: 'command',
            match: 'today',
            permission: null, // read-only, open to everyone
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildTodayList(config, clock()));
            }
        }
    ];
}

module.exports = { createTodayRoutes };
