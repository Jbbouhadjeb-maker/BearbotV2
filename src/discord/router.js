const { MessageFlags, PermissionFlagsBits } = require('discord.js');

const KINDS = {
    command: i => i.isChatInputCommand(),
    button: i => i.isButton(),
    stringSelect: i => i.isStringSelectMenu(),
    channelSelect: i => i.isChannelSelectMenu(),
    roleSelect: i => i.isRoleSelectMenu(),
    modal: i => i.isModalSubmit()
};

const PERMISSIONS = {
    ManageGuild: PermissionFlagsBits.ManageGuild
};

const DENIED_MESSAGE = '❌ You need the **Manage Server** permission to do this.';
const ERROR_MESSAGE = '❌ Something went wrong. Please try again.';

function validateRoute(route) {
    if (!KINDS[route.kind]) throw new Error(`Route "${route.name}": unknown kind "${route.kind}"`);
    if (route.permission != null && !PERMISSIONS[route.permission]) {
        throw new Error(`Route "${route.name}": unknown permission "${route.permission}"`);
    }
    if (typeof route.handle !== 'function') throw new Error(`Route "${route.name}": handle must be a function`);
    const m = route.match;
    if (typeof m !== 'string' && !(m instanceof RegExp) && typeof m !== 'function') {
        throw new Error(`Route "${route.name}": match must be a string, RegExp or function`);
    }
}

function matches(route, interaction) {
    if (!KINDS[route.kind](interaction)) return false;
    const key = route.kind === 'command' ? interaction.commandName : interaction.customId;
    if (typeof route.match === 'string') return key === route.match;
    if (route.match instanceof RegExp) return route.match.test(key);
    return route.match(key);
}

async function replyEphemeral(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) return interaction.followUp(payload);
    return interaction.reply(payload);
}

// Each route declares its own permission, so members can use member-facing flows
// (e.g. finishing /redeem or /edit-account) while config actions stay admin-only.
//
// route = { name, kind, match, permission: null | 'ManageGuild', handle(interaction, ctx) }
function createRouter(routes, { logger }) {
    routes.forEach(validateRoute);

    return async function route(interaction, ctx) {
        if (!interaction.guildId) return; // DMs are ignored

        const who = interaction.user?.tag || 'unknown';
        const what = interaction.customId || interaction.commandName || interaction.type;
        logger.info(`🎛️  [${interaction.guildId}] interaction "${what}" by ${who}`);

        const target = routes.find(r => matches(r, interaction));
        if (!target) {
            logger.debug(`[${interaction.guildId}] no route for "${what}"`);
            return;
        }

        try {
            if (target.permission && !interaction.memberPermissions?.has(PERMISSIONS[target.permission])) {
                if (interaction.isRepliable()) await replyEphemeral(interaction, DENIED_MESSAGE);
                return;
            }
            await target.handle(interaction, ctx);
        } catch (err) {
            logger.error(`❌ [${interaction.guildId}] interaction "${what}" (${target.name}) failed:`, err);
            if (!interaction.isRepliable()) return;
            try {
                await replyEphemeral(interaction, ERROR_MESSAGE);
            } catch (replyErr) {
                logger.warn(`⚠️  [${interaction.guildId}] could not report the error to the user:`, replyErr.message);
            }
        }
    };
}

module.exports = { createRouter, DENIED_MESSAGE, ERROR_MESSAGE };
