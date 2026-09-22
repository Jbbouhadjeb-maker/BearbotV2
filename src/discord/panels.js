// Tracks the live /config panel message per guild so it can be refreshed in place
// after edits made through ephemeral follow-ups. The message ids are also stored,
// so the panel keeps updating after a restart.
function createPanelRegistry({ render, client = null, repo = null }) {
    const panels = new Map();

    function set(guildId, message) {
        panels.set(guildId, message);
        if (repo && message?.channelId && message?.id) {
            Promise.resolve(repo.setPanel(guildId, message.channelId, message.id)).catch(() => {});
        }
    }

    // Re-fetches the stored panel message once per process, after a restart.
    async function rehydrate(guildId) {
        if (!repo || !client) return null;
        const stored = await repo.getPanel(guildId);
        if (!stored) return null;
        try {
            const channel = await client.channels.fetch(stored.channelId);
            const message = await channel.messages.fetch(stored.messageId);
            panels.set(guildId, message);
            return message;
        } catch {
            await repo.setPanel(guildId, null, null); // message or channel is gone
            return null;
        }
    }

    async function refresh(guildId, config) {
        const msg = panels.get(guildId) ?? (await rehydrate(guildId));
        if (!msg) return;
        try {
            await msg.edit(render(config));
        } catch {
            panels.delete(guildId); // message gone/expired
            if (repo) await repo.setPanel(guildId, null, null);
        }
    }

    return { set, refresh, rehydrate, has: guildId => panels.has(guildId) };
}

module.exports = { createPanelRegistry };
