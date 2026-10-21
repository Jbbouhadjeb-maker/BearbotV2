const { PermissionFlagsBits } = require('discord.js');

// Minimal stand-in for a discord.js interaction. Records every response call so tests can
// assert on what the bot sent, and mirrors discord.js' "already replied" rules.
//
// kind: 'command' | 'button' | 'stringSelect' | 'channelSelect' | 'roleSelect' | 'modal'
function fakeInteraction({
    kind,
    name,
    customId,
    guildId = 'guild-1',
    // Only the handlers that check whether the bot can post read this; the rest
    // run without one, as they did before it existed.
    guild = null,
    userId = 'user-1',
    admin = false,
    options = {},
    values = [],
    fields = {},
    repliable = true,
    replyMessage = { id: 'reply-message', edit: async () => {} }
} = {}) {
    const calls = [];

    const interaction = {
        type: kind,
        guildId,
        guild,
        user: { id: userId, tag: `${userId}#0001` },
        commandName: kind === 'command' ? name : undefined,
        customId: kind === 'command' ? undefined : customId,
        values,
        replied: false,
        deferred: false,
        calls,
        memberPermissions: { has: flag => admin && flag === PermissionFlagsBits.ManageGuild },

        isChatInputCommand: () => kind === 'command',
        isButton: () => kind === 'button',
        isStringSelectMenu: () => kind === 'stringSelect',
        isChannelSelectMenu: () => kind === 'channelSelect',
        isRoleSelectMenu: () => kind === 'roleSelect',
        isModalSubmit: () => kind === 'modal',
        isRepliable: () => repliable,

        options: { getString: optionName => options[optionName] ?? null },
        fields: {
            getTextInputValue(fieldId) {
                if (!Object.hasOwn(fields, fieldId)) throw new Error(`Modal field "${fieldId}" not provided`);
                return fields[fieldId];
            }
        },

        async reply(payload) {
            if (interaction.replied || interaction.deferred) throw new Error('Interaction already acknowledged');
            interaction.replied = true;
            calls.push({ method: 'reply', payload });
        },
        async update(payload) {
            if (interaction.replied || interaction.deferred) throw new Error('Interaction already acknowledged');
            interaction.replied = true;
            calls.push({ method: 'update', payload });
        },
        async showModal(modal) {
            if (interaction.replied || interaction.deferred) throw new Error('Interaction already acknowledged');
            interaction.replied = true;
            calls.push({ method: 'showModal', payload: modal });
        },
        async deferReply(payload) {
            interaction.deferred = true;
            calls.push({ method: 'deferReply', payload });
        },
        async deferUpdate(payload) {
            if (interaction.replied || interaction.deferred) throw new Error('Interaction already acknowledged');
            interaction.deferred = true;
            calls.push({ method: 'deferUpdate', payload });
        },
        // Mirrors discord.js, which throws InteractionNotReplied here. Without that
        // rule a test would pass against a handler Discord rejects — which is the
        // exact failure this fake exists to catch.
        async editReply(payload) {
            if (!interaction.replied && !interaction.deferred) throw new Error('Interaction has not been replied to');
            interaction.replied = true;
            calls.push({ method: 'editReply', payload });
        },
        async followUp(payload) {
            calls.push({ method: 'followUp', payload });
        },
        async fetchReply() {
            return replyMessage;
        }
    };

    return interaction;
}

// The single response call a handler made (asserts there was exactly one).
function onlyCall(interaction) {
    if (interaction.calls.length !== 1) {
        throw new Error(`Expected exactly 1 response call, got ${interaction.calls.length}`);
    }
    return interaction.calls[0];
}

// The one real response, whether or not the router deferred first. For a walk
// through mixed steps, where whether a given step defers is not the point.
function lastResponse(interaction) {
    const responses = interaction.calls.filter(c => !c.method.startsWith('defer'));
    if (responses.length !== 1) {
        throw new Error(`Expected exactly 1 response, got ${responses.length}`);
    }
    return responses[0];
}

// The same, for a route that MUST have deferred: asserting the acknowledgement is
// there rather than skipping past it is the point — it is what keeps the route
// inside Discord's three-second limit.
function finalCall(interaction) {
    const first = interaction.calls[0];
    if (!first?.method.startsWith('defer')) {
        throw new Error(`Expected a deferral first, got ${first?.method ?? 'nothing'}`);
    }
    return lastResponse(interaction);
}

// discord.js builders → plain JSON; plain objects pass through.
function toJSON(value) {
    if (Array.isArray(value)) return value.map(toJSON);
    return value && typeof value.toJSON === 'function' ? value.toJSON() : value;
}

module.exports = { fakeInteraction, onlyCall, finalCall, lastResponse, toJSON };
