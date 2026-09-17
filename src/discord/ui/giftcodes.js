const { ActionRowBuilder, EmbedBuilder, StringSelectMenuBuilder } = require('discord.js');

const { buildCustomId } = require('../customId');

// Known redemption statuses. NOTE (plan Phase 5 / PRD bug #5): the redeem engine returns
// statuses such as failed/pending/error that are missing here, so they render as ❓.
const REDEEM_STATUS_EMOJI = {
    success: '✅',
    already_redeemed: '⚠️',
    invalid_code: '❌',
    expired: '⏳',
    captcha_required: '🔐',
    rate_limited: '⏱️',
    network_error: '🌐',
    unknown_error: '❓'
};

function buildGiftCodeListEmbed(codeList) {
    const fields = codeList.slice(0, 25).map(code => ({
        name: code.code,
        value: `Status: \`${code.status}\`\nFound: ${new Date(code.firstSeenAt).toLocaleDateString()}`,
        inline: true
    }));

    return new EmbedBuilder()
        .setTitle(`🎁 Available Gift Codes`)
        .setColor(0xffd700)
        .addFields(fields)
        .setFooter({ text: `Total: ${codeList.length} code(s)` })
        .setTimestamp();
}

function buildScannerStatusEmbed(stats) {
    return new EmbedBuilder()
        .setTitle('🎁 Gift Code Scanner Status')
        .setColor(0x5865f2)
        .addFields(
            {
                name: 'Last Scan',
                value: stats.lastScanTime ? new Date(stats.lastScanTime).toLocaleString() : 'Never',
                inline: true
            },
            { name: 'Scan Count', value: String(stats.scanCount), inline: true },
            { name: 'Codes Found', value: String(stats.totalCodesFound), inline: true },
            { name: 'Total Unique Codes', value: String(stats.totalUniqueCodesInDb), inline: true },
            { name: 'New Codes', value: String(stats.newCodes), inline: true },
            { name: 'Active Codes', value: String(stats.activeCodes), inline: true }
        )
        .setFooter({ text: stats.lastError || 'No errors' })
        .setTimestamp();
}

function buildNewCodeEmbed(codeData) {
    return new EmbedBuilder()
        .setTitle('🎁 New Kingshot Gift Code Detected!')
        .setColor(0x00ff00)
        .addFields(
            { name: 'Code', value: `\`${codeData.code}\``, inline: false },
            { name: 'Source', value: codeData.source, inline: true }
        )
        .setTimestamp();
}

function buildRedeemAccountSelect(code, accounts) {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(buildCustomId('kingshot_redeem_select', code))
            .setPlaceholder('Select accounts to redeem on...')
            .setMinValues(1)
            .setMaxValues(Math.min(accounts.length, 25))
            .addOptions(
                accounts.map(acc => ({
                    label: acc.name,
                    value: acc.id,
                    description: `ID: ${acc.playerId} | Kingdom: ${acc.kingdom}`
                }))
            )
    );
}

function buildRedeemResultsEmbed(code, results) {
    const fields = results.map(r => ({
        name: `${REDEEM_STATUS_EMOJI[r.result.status] || '❓'} ${r.name}`,
        value: r.result.message || 'No message',
        inline: false
    }));

    return new EmbedBuilder()
        .setTitle(`🎁 Redeem Results for \`${code}\``)
        .setColor(0x5865f2)
        .addFields(fields)
        .setTimestamp();
}

module.exports = {
    REDEEM_STATUS_EMOJI,
    buildGiftCodeListEmbed,
    buildScannerStatusEmbed,
    buildNewCodeEmbed,
    buildRedeemAccountSelect,
    buildRedeemResultsEmbed
};
