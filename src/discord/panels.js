// Tracks the live /config panel message per guild so it can be refreshed in place
// after edits made through ephemeral follow-ups. The message ids are also stored,
// so the panel keeps updating after a restart.
// `issuesFor` lets the registry mark a panel whose channels the bot cannot use,
// without importing the checker itself — the same injection `render` already
// uses, which keeps this module free of Discord specifics.
function createPanelRegistry({ render, client = null, repo = null, issuesFor = () => [] }) {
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
            await msg.edit(render(config, new Date(), issuesFor(msg.guild, config)));
        } catch {
            panels.delete(guildId); // message gone/expired
            if (repo) await repo.setPanel(guildId, null, null);
        }
    }

    // Stop tracking this guild's panel, in memory and on disk.
    //
    // Both, because `refresh` reads the in-memory message first — clearing only the
    // stored pointer would leave a live handle that keeps editing a panel describing
    // a server that no longer exists.
    async function forget(guildId) {
        panels.delete(guildId);
        if (repo) await repo.setPanel(guildId, null, null);
    }

    return { set, refresh, rehydrate, forget, has: guildId => panels.has(guildId) };
}

module.exports = { createPanelRegistry };
