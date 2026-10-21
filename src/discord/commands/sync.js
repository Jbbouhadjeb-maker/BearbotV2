const { createHash } = require('crypto');

const { commandDefinitions } = require('./definitions');

const noOps = { info() {}, warn() {}, error() {} };

// Discord returns far more per command than we send: an id, a version, permission
// fields, localisation maps. Comparing all of that against our definitions would
// report drift on every single boot and re-register for ever — swapping a silent
// failure for a loud one.
//
// The name set is the right granularity. It catches what actually goes wrong out
// there: a set Discord wiped, a half-registered set, a renamed command. Changes on
// OUR side — a new description, a changed option — are already caught by the hash,
// and Discord does not quietly rewrite the options we gave it.
function sameNames(live, definitions) {
    const theirs = [...live.values()].map(cmd => cmd.name).sort();
    const ours = definitions.map(cmd => cmd.name).sort();
    return theirs.length === ours.length && theirs.every((name, i) => name === ours[i]);
}

// Asks Discord what it currently holds for this scope. An unreadable answer counts
// as drift, not as agreement: no information is not evidence that everything is
// fine, and re-registering costs one call while wrongly skipping costs every
// command in every server until someone notices.
async function liveMatches(client, { devGuildId, definitions, logger, scope }) {
    try {
        const live = await client.application.commands.fetch(devGuildId ? { guildId: devGuildId } : {});
        return sameNames(live, definitions);
    } catch (err) {
        logger.warn(`🔧 Could not read Discord's command set for ${scope} (${err.message}) — registering anyway`);
        return false;
    }
}

// A guild-scoped registration REPLACES the global one for that guild, it does not
// add to it. So with DEV_GUILD_ID set, every other server the bot is in keeps
// whatever was registered globally last — which is how a bot ends up showing two
// commands in one server and eleven in another, with a startup log that says
// "Registered 11 commands" and looks like success.
function warnIfScopeHidesServers(client, { devGuildId, logger, ops }) {
    if (!devGuildId) return;
    const total = client.guilds?.cache?.size ?? 0;
    if (total <= 1) return;

    const here = client.guilds.cache.get(devGuildId)?.name ?? devGuildId;
    const others = total - 1;
    const message =
        `DEV_GUILD_ID is set, so only "${here}" has the current commands — ` +
        `the other ${others} server(s) see the global set, which may be stale. ` +
        'Unset DEV_GUILD_ID to register everywhere.';

    logger.warn(`⚠️  ${message}`);
    ops.error(message);
}

// Registers slash commands to DEV_GUILD_ID (instant, for testing) when set, otherwise globally.
// The definitions are hashed and the hash is stored, so Discord is only called when
// something actually changed (or when `force` is set by scripts/deploy-commands.js).
//
// The hash alone is not enough to skip: it records what WE last sent, and Discord's
// copy can change without us. Removing the bot from a guild drops that guild's
// commands, so a hash-only check meant re-adding the bot left it with none, while
// the log cheerfully said "unchanged".
async function syncCommands(
    client,
    { devGuildId, logger, meta, ops = noOps, definitions = commandDefinitions, force = false }
) {
    const scope = devGuildId ? `guild:${devGuildId}` : 'global';
    const key = `commands_hash:${scope}`;
    const hash = createHash('sha256').update(JSON.stringify(definitions)).digest('hex');

    warnIfScopeHidesServers(client, { devGuildId, logger, ops });

    if (!force && (await meta.get(key)) === hash) {
        if (await liveMatches(client, { devGuildId, definitions, logger, scope })) {
            logger.info(`🔧 Slash commands unchanged (${scope}) — skipping registration`);
            return { registered: false, hash };
        }
        logger.warn(`🔧 Discord's command set for ${scope} has drifted from ours — re-registering`);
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

// Removes a guild's own commands so it falls back to the global set.
//
// Needed because a guild command SHADOWS a global one of the same name. A dev guild
// left over from guild-scoped testing keeps serving its old copies for ever, and
// since that is the server you test in, the staleness is invisible exactly where
// you would look for it.
async function clearGuildCommands(client, { guildId, logger, meta }) {
    await client.application.commands.set([], guildId);
    await meta.remove(`commands_hash:guild:${guildId}`);
    logger.info(`🔧 Cleared guild commands for ${guildId} — it now uses the global set`);
    return { cleared: true };
}

module.exports = { syncCommands, clearGuildCommands };
