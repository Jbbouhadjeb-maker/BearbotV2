const { buildPanel } = require('../../ui/panel');

const routes = [
    {
        name: 'config',
        kind: 'command',
        match: 'config',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const config = await ctx.guildConfigs.load(interaction.guildId);
            await interaction.reply(buildPanel(config));
            ctx.panels.set(interaction.guildId, await interaction.fetchReply());
        }
    }
];

module.exports = { routes };
