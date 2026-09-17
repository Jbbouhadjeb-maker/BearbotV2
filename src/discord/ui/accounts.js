const { ActionRowBuilder, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');

const { buildCustomId } = require('../customId');

function buildAccountRegisteredEmbed(account) {
    return new EmbedBuilder()
        .setTitle('✅ Account Registered')
        .setColor(0x00ff00)
        .addFields(
            { name: 'Name', value: account.name || 'N/A', inline: true },
            { name: 'Player ID', value: account.playerId, inline: true },
            { name: 'Kingdom', value: account.kingdom, inline: true }
        )
        .setTimestamp();
}

function buildAccountUpdatedEmbed({ name, playerId, kingdom }) {
    return new EmbedBuilder()
        .setTitle('✅ Account Updated')
        .setColor(0x00ff00)
        .addFields(
            { name: 'Name', value: name, inline: true },
            { name: 'Player ID', value: playerId, inline: true },
            { name: 'Kingdom', value: kingdom, inline: true }
        )
        .setTimestamp();
}

function buildAccountListEmbed(accounts) {
    const fields = accounts.map((acc, idx) => ({
        name: `${idx + 1}. ${acc.name}`,
        value: `Player ID: \`${acc.playerId}\`\nKingdom: \`${acc.kingdom}\`\nID: \`${acc.id}\``,
        inline: false
    }));

    return new EmbedBuilder().setTitle(`🎮 Your Kingshot Accounts`).setColor(0x5865f2).addFields(fields).setTimestamp();
}

function buildEditAccountModal(account) {
    return new ModalBuilder()
        .setCustomId(buildCustomId('kingshot_edit_account', account.id))
        .setTitle('Edit Account')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('name')
                    .setLabel('Account Name (optional)')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(false)
                    .setMaxLength(50)
                    .setValue(account.name || '')
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('player_id')
                    .setLabel('Player ID')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setValue(account.playerId)
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('kingdom')
                    .setLabel('Kingdom')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setValue(account.kingdom)
            )
        );
}

module.exports = {
    buildAccountRegisteredEmbed,
    buildAccountUpdatedEmbed,
    buildAccountListEmbed,
    buildEditAccountModal
};
