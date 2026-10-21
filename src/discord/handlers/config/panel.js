const { checkRouting } = require('../../permissions');
const { buildPanel } = require('../../ui/panel');

// A factory taking the clock, like every other route module here.
//
// It used to call `new Date()` inline, which is right in production and untestable
// everywhere else: the panel's rotation field names the current week, so a test
// pinning it to a fixed Sunday passed only while the real date happened to fall in
// the same week, and started failing on its own two days later.
function createPanelRoutes({ clock = () => new Date() } = {}) {
    return [
        {
            name: 'config',
            kind: 'command',
            match: 'config',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                await interaction.reply(buildPanel(config, clock(), checkRouting(interaction.guild, config)));
                ctx.panels.set(interaction.guildId, await interaction.fetchReply());
            }
        }
    ];
}

module.exports = { createPanelRoutes };
