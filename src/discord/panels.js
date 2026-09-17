// Tracks the live /config panel message per guild so it can be refreshed in place
// after edits made through ephemeral follow-ups. In memory only (persisted in Phase 2).
function createPanelRegistry({ render }) {
    const panels = new Map();

    function set(guildId, message) {
        panels.set(guildId, message);
    }

    async function refresh(guildId, config) {
        const msg = panels.get(guildId);
        if (!msg) return;
        try {
            await msg.edit(render(config));
        } catch {
            panels.delete(guildId); // message gone/expired
        }
    }

    return { set, refresh, has: guildId => panels.has(guildId) };
}

module.exports = { createPanelRegistry };
