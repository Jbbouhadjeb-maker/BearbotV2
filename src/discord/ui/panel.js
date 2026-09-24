const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');

const { MAX_EVENTS } = require('../../config/constants');
const { formatEventLine } = require('../../domain/messages');
const { rotationWeek } = require('../../domain/schedule');
const { startDateParts } = require('../../lib/time');

// Leads with the week the rotation is in now, not just the stored anchor: the
// anchor alone is arithmetic the reader has to do to notice it is wrong.
function rotationField(anchorDate, now = new Date()) {
    if (!anchorDate) return 'Not set';
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return `Week ${rotationWeek(today, startDateParts(anchorDate))} this week\n_week 1: ${anchorDate}_`;
}

function buildPanel(config, now = new Date()) {
    const events = config.events || [];
    const list = events.length
        ? events.map(formatEventLine).join('\n')
        : '_No events yet. Click **➕ Add Event** to create one._';

    const embed = new EmbedBuilder()
        .setTitle('⚙️ Bot Configuration Panel')
        .setColor(0x5865f2)
        .setDescription(`**Events (${events.length}/${MAX_EVENTS})** · _all times UTC_\n${list}`)
        .addFields(
            { name: '📢 Channel', value: config.channelId ? `<#${config.channelId}>` : 'Not set', inline: true },
            { name: '🏷️ Role', value: config.mentionRole ? `<@&${config.mentionRole}>` : '@everyone', inline: true },
            { name: '🔄 Rotation', value: rotationField(config.cycleAnchorDate, now), inline: true },
            {
                name: '📅 Start Date (interval anchor)',
                value: config.startDate ? `${String(config.startDate).slice(0, 10)} (UTC)` : 'Not set'
            }
        );

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('evt_add')
                    .setLabel('Add Event')
                    .setEmoji('➕')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('evt_edit')
                    .setLabel('Edit Event')
                    .setEmoji('✏️')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('evt_remove')
                    .setLabel('Remove Event')
                    .setEmoji('🗑️')
                    .setStyle(ButtonStyle.Danger)
            ),
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('set_channel')
                    .setLabel('Channel')
                    .setEmoji('📢')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_role')
                    .setLabel('Role')
                    .setEmoji('🏷️')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_start')
                    .setLabel('Start Date')
                    .setEmoji('📅')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('set_cycle')
                    .setLabel('Rotation Week')
                    .setEmoji('🔄')
                    .setStyle(ButtonStyle.Secondary)
            )
        ]
    };
}

module.exports = { buildPanel };
