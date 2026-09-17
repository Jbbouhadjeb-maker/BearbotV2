const { DEFAULT_TZ } = require('../config/constants');
const { migrateGuildConfig } = require('./migrateLegacy');

// Guild-wide settings are shared; each guild owns a list of custom events.
function defaultGuildConfig() {
    return {
        startDate: null, // anchor used by interval-type events
        channelId: null,
        mentionRole: null,
        timezone: DEFAULT_TZ,
        events: []
    };
}

// Returns the (migrated) config for a guild, creating a default entry in `allConfig` if missing.
function getGuildConfig(allConfig, guildId) {
    if (!allConfig[guildId] || typeof allConfig[guildId] !== 'object') {
        allConfig[guildId] = defaultGuildConfig();
    }
    return migrateGuildConfig(allConfig[guildId]);
}

function getMention(config) {
    return config.mentionRole ? `<@&${config.mentionRole}>` : '@everyone';
}

module.exports = { defaultGuildConfig, getGuildConfig, getMention };
