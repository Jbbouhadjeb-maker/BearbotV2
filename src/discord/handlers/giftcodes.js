const { MessageFlags } = require('discord.js');

const validation = require('../../domain/validation');
const { parseCustomId } = require('../customId');
const {
    buildGiftCodeListEmbed,
    buildRedeemAccountSelect,
    buildRedeemResultsEmbed,
    buildScannerStatusEmbed
} = require('../ui/giftcodes');

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

const routes = [
    {
        name: 'giftcodes',
        kind: 'command',
        match: 'giftcodes',
        permission: null,
        async handle(interaction, ctx) {
            const codeList = Object.values(await ctx.giftCodes.getAllCodes());
            if (codeList.length === 0) {
                return interaction.reply(ephemeral(`🎁 No gift codes have been discovered yet.`));
            }
            return interaction.reply({ embeds: [buildGiftCodeListEmbed(codeList)], flags: MessageFlags.Ephemeral });
        }
    },
    {
        name: 'giftcode-status',
        kind: 'command',
        match: 'giftcode-status',
        permission: 'ManageGuild',
        async handle(interaction, ctx) {
            const stats = await ctx.giftCodes.getStats();
            return interaction.reply({ embeds: [buildScannerStatusEmbed(stats)], flags: MessageFlags.Ephemeral });
        }
    },
    {
        name: 'redeem',
        kind: 'command',
        match: 'redeem',
        permission: null,
        async handle(interaction, ctx) {
            const accounts = await ctx.accounts.getUserAccounts(interaction.user.id);
            if (accounts.length === 0) {
                return interaction.reply(
                    ephemeral(`❌ You have no registered Kingshot accounts. Use \`/register\` first!`)
                );
            }

            const codeValidation = validation.validateGiftCode(interaction.options.getString('code'));
            if (!codeValidation.valid) return interaction.reply(ephemeral(`❌ ${codeValidation.error}`));

            if (!(await ctx.giftCodes.getCodeStatus(codeValidation.value))) {
                return interaction.reply(ephemeral(`❌ This code doesn't exist in our database yet.`));
            }

            return interaction.reply({
                content: `🎁 Select which accounts to redeem **\`${codeValidation.value}\`** on:`,
                components: [buildRedeemAccountSelect(codeValidation.value, accounts)],
                flags: MessageFlags.Ephemeral
            });
        }
    },
    {
        name: 'redeem-select',
        kind: 'stringSelect',
        match: id => id.startsWith('kingshot_redeem_select:'),
        permission: null, // members redeem on their own accounts (was blocked by the old global gate)
        async handle(interaction, ctx) {
            const [, code] = parseCustomId(interaction.customId);
            const selectedIds = interaction.values;
            const selectedAccounts = (await ctx.accounts.getUserAccounts(interaction.user.id)).filter(a =>
                selectedIds.includes(a.id)
            );

            if (selectedAccounts.length === 0) {
                return interaction.reply(ephemeral(`❌ No valid accounts selected.`));
            }

            // NOTE (plan Phase 5 / PRD bugs #2, #3): no deferReply before this loop, and the
            // redeemer's rate limiter rejects accounts after the first. Kept as-is for now.
            const results = [];
            for (const account of selectedAccounts) {
                const result = await ctx.redeemer.redeemCode(code, account.playerId, account.kingdom);
                results.push({ name: account.name, playerId: account.playerId, kingdom: account.kingdom, result });
            }

            return interaction.reply({
                embeds: [buildRedeemResultsEmbed(code, results)],
                flags: MessageFlags.Ephemeral
            });
        }
    }
];

module.exports = { routes };
