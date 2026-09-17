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

// discord.js builders → plain JSON; plain objects pass through.
function toJSON(value) {
    if (Array.isArray(value)) return value.map(toJSON);
    return value && typeof value.toJSON === 'function' ? value.toJSON() : value;
}

module.exports = { fakeInteraction, onlyCall, toJSON };
