const { MessageFlags } = require('discord.js');

const { commandDefinitions } = require('../commands/definitions');
const { buildHelp } = require('../ui/help');

// `routes` is the live route table, passed in by createRoutes so help can read
// each command's permission instead of restating it. See discord/routes.js.
function createHelpRoutes({ routes = [], definitions = commandDefinitions } = {}) {
    return [
        {
            name: 'help',
            kind: 'command',
            match: 'help',
            permission: null, // everyone can ask what the bot does
            async handle(interaction) {
                return interaction.reply({
                    embeds: [buildHelp(definitions, routes)],
                    flags: MessageFlags.Ephemeral
                });
            }
        }
    ];
}

module.exports = { createHelpRoutes };
