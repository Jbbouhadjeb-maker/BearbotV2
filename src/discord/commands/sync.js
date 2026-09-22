const { createHash } = require('crypto');

const { commandDefinitions } = require('./definitions');

// Registers slash commands to DEV_GUILD_ID (instant, for testing) when set, otherwise globally.
// The definitions are hashed and the hash is stored, so Discord is only called when
// something actually changed (or when `force` is set by scripts/deploy-commands.js).
async function syncCommands(client, { devGuildId, logger, meta, definitions = commandDefinitions, force = false }) {
    const scope = devGuildId ? `guild:${devGuildId}` : 'global';
    const key = `commands_hash:${scope}`;
    const hash = createHash('sha256').update(JSON.stringify(definitions)).digest('hex');

    if (!force && (await meta.get(key)) === hash) {
        logger.info(`🔧 Slash commands unchanged (${scope}) — skipping registration`);
        return { registered: false, hash };
    }

    if (devGuildId) {
        await client.application.commands.set(definitions, devGuildId);
        logger.info(`🔧 Registered ${definitions.length} commands in dev guild ${devGuildId}`);
    } else {
        await client.application.commands.set(definitions);
        logger.info(`🔧 Registered ${definitions.length} global commands`);
    }

    await meta.set(key, hash);
    return { registered: true, hash };
}

module.exports = { syncCommands };
