const { resetConfig } = require('../../../domain/setup');
const { buildResetConfirm, buildStep } = require('../../ui/setup');
const { persistGuildConfig } = require('./persist');

// Starting over, deliberately.
//
// The panel can delete one event or one group, but there was no way back to a
// clean server — which mattered because a server's setup survives the bot being
// removed and re-added. Without this, "start fresh" meant editing the database.
//
// Guarded by a confirm rather than by being hard to find: a reset that is hidden
// is a reset people do the dangerous way instead.

function createResetRoutes({ clock = () => new Date() } = {}) {
    return [
        {
            name: 'config-reset',
            kind: 'button',
            match: 'cfg_reset',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const config = await ctx.guildConfigs.load(interaction.guildId);
                return interaction.reply(buildResetConfirm(config));
            }
        },
        {
            name: 'config-reset-cancel',
            kind: 'button',
            match: 'cfg_reset_no',
            permission: 'ManageGuild',
            async handle(interaction) {
                return interaction.update({
                    content: '👍 Nothing changed.',
                    embeds: [],
                    components: []
                });
            }
        },
        {
            name: 'config-reset-confirm',
            kind: 'button',
            match: 'cfg_reset_yes',
            permission: 'ManageGuild',
            async handle(interaction, ctx) {
                const current = await ctx.guildConfigs.load(interaction.guildId);
                const fresh = resetConfig(current);

                // Forgotten BEFORE the save: the old panel message describes a
                // server that no longer exists, and `persistGuildConfig` would
                // otherwise refresh it on the way past. Cleared first, the refresh
                // finds nothing and does nothing.
                await ctx.panels.forget(interaction.guildId);
                await persistGuildConfig(ctx, interaction.guildId, fresh);

                // Straight into the first question rather than back to the panel:
                // the server now needs every answer, and `buildStep` derives that
                // from the config it is handed — there is nothing to keep in step.
                return interaction.update(buildStep(fresh, clock()));
            }
        }
    ];
}

module.exports = { createResetRoutes };
