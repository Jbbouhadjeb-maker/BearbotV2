const { commandDefinitions } = require('./definitions');

// Registers slash commands: to DEV_GUILD_ID (instant, for testing) when set, otherwise globally.
// NOTE (plan Phase 2): will only re-register when the definitions change.
async function registerCommands(client, { devGuildId, logger, definitions = commandDefinitions }) {
    if (devGuildId) {
        await client.application.commands.set(definitions, devGuildId);
        logger.info(`🔧 Registered ${definitions.length} commands in dev guild ${devGuildId}`);
    } else {
        await client.application.commands.set(definitions);
        logger.info(`🔧 Registered ${definitions.length} global commands`);
    }
}

module.exports = { registerCommands };
