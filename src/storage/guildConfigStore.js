const fs = require('fs');

const { getGuildConfig } = require('../domain/guildConfig');

// JSON-file store for per-guild reminder config (replaced by SQLite in Phase 2).
function createGuildConfigStore({ file = './config.json' } = {}) {
    function loadAll() {
        if (!fs.existsSync(file)) return {};
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
            return {};
        }
    }

    function saveAll(allConfig) {
        fs.writeFileSync(file, JSON.stringify(allConfig, null, 2));
    }

    // Migrated config for one guild (a default one if the guild has none yet; not saved).
    function load(guildId) {
        return getGuildConfig(loadAll(), guildId);
    }

    // Persist a single guild's config by re-reading the file first, so concurrent
    // changes to other guilds are not clobbered (read-merge-write is atomic here:
    // no awaits between read and write, and writeFileSync is blocking).
    function save(guildId, guildConfig) {
        const fresh = loadAll();
        fresh[guildId] = guildConfig;
        saveAll(fresh);
    }

    return { loadAll, load, save };
}

module.exports = { createGuildConfigStore };
