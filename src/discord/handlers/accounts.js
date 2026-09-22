const { MessageFlags } = require('discord.js');

const validation = require('../../domain/validation');
const { parseCustomId } = require('../customId');
const {
    buildAccountListEmbed,
    buildAccountRegisteredEmbed,
    buildAccountUpdatedEmbed,
    buildEditAccountModal
} = require('../ui/accounts');

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

// Runs validators in order; returns the first error reply or the validated values.
function validateAccountInput({ playerId, kingdom, name }) {
    const checks = {
        playerId: validation.validatePlayerId(playerId),
        kingdom: validation.validateKingdom(kingdom),
        name: validation.validateAccountName(name)
    };
    for (const result of Object.values(checks)) {
        if (!result.valid) return { error: `❌ ${result.error}` };
    }
    return { playerId: checks.playerId.value, kingdom: checks.kingdom.value, name: checks.name.value };
}

const routes = [
    {
        name: 'register',
        kind: 'command',
        match: 'register',
        permission: null,
        async handle(interaction, ctx) {
            const input = validateAccountInput({
                playerId: interaction.options.getString('player_id'),
                kingdom: interaction.options.getString('kingdom'),
                name: interaction.options.getString('name')
            });
            if (input.error) return interaction.reply(ephemeral(input.error));

            const userId = interaction.user.id;
            const accounts = await ctx.accounts.getUserAccounts(userId);
            const max = ctx.env.kingshot.maxAccountsPerUser;

            if (accounts.length >= max) {
                return interaction.reply(ephemeral(`❌ You've reached the account limit (${max}).`));
            }
            if (accounts.some(a => a.playerId === input.playerId)) {
                return interaction.reply(ephemeral(`❌ This Player ID is already registered to your account.`));
            }
            if (await ctx.accounts.findAccountByPlayerId(input.playerId)) {
                return interaction.reply(
                    ephemeral(
                        `❌ This Player ID is already associated with another Discord account. If this is your account, contact an administrator.`
                    )
                );
            }

            const account = await ctx.accounts.addAccount(userId, input.playerId, input.kingdom, input.name);
            return interaction.reply({ embeds: [buildAccountRegisteredEmbed(account)], flags: MessageFlags.Ephemeral });
        }
    },
    {
        name: 'accounts',
        kind: 'command',
        match: 'accounts',
        permission: null,
        async handle(interaction, ctx) {
            const accounts = await ctx.accounts.getUserAccounts(interaction.user.id);
            if (accounts.length === 0) {
                return interaction.reply(
                    ephemeral(`🎮 You have no registered Kingshot accounts. Use \`/register\` to add one!`)
                );
            }
            return interaction.reply({ embeds: [buildAccountListEmbed(accounts)], flags: MessageFlags.Ephemeral });
        }
    },
    {
        name: 'remove-account',
        kind: 'command',
        match: 'remove-account',
        permission: null,
        async handle(interaction, ctx) {
            const accountId = interaction.options.getString('account_id');
            const userId = interaction.user.id;

            const account = await ctx.accounts.findAccount(userId, accountId);
            if (!account) return interaction.reply(ephemeral(`❌ Account not found.`));

            await ctx.accounts.removeAccount(userId, accountId);
            return interaction.reply(
                ephemeral(`🗑️ Removed account **${account.name}** (Player ID: ${account.playerId})`)
            );
        }
    },
    {
        name: 'edit-account',
        kind: 'command',
        match: 'edit-account',
        permission: null,
        async handle(interaction, ctx) {
            const accountId = interaction.options.getString('account_id');
            const account = await ctx.accounts.findAccount(interaction.user.id, accountId);
            if (!account) return interaction.reply(ephemeral(`❌ Account not found.`));
            return interaction.showModal(buildEditAccountModal(account));
        }
    },
    {
        name: 'edit-account-modal',
        kind: 'modal',
        match: id => id.startsWith('kingshot_edit_account:'),
        permission: null, // members edit their own accounts (was blocked by the old global gate)
        async handle(interaction, ctx) {
            const [, accountId] = parseCustomId(interaction.customId);
            const userId = interaction.user.id;

            const input = validateAccountInput({
                name: interaction.fields.getTextInputValue('name').trim() || null,
                playerId: interaction.fields.getTextInputValue('player_id').trim(),
                kingdom: interaction.fields.getTextInputValue('kingdom').trim()
            });
            if (input.error) return interaction.reply(ephemeral(input.error));

            const account = await ctx.accounts.findAccount(userId, accountId);
            if (!account) return interaction.reply(ephemeral(`❌ Account not found.`));

            // Check if new Player ID is already in use by this user or another user
            if (input.playerId !== account.playerId) {
                const accounts = await ctx.accounts.getUserAccounts(userId);
                if (accounts.some(a => a.playerId === input.playerId)) {
                    return interaction.reply(ephemeral(`❌ This Player ID is already registered to your account.`));
                }
                if (await ctx.accounts.findAccountByPlayerId(input.playerId)) {
                    return interaction.reply(
                        ephemeral(`❌ This Player ID is already associated with another Discord account.`)
                    );
                }
            }

            const updated = { name: input.name || account.name, playerId: input.playerId, kingdom: input.kingdom };
            await ctx.accounts.updateAccount(userId, accountId, updated);
            return interaction.reply({ embeds: [buildAccountUpdatedEmbed(updated)], flags: MessageFlags.Ephemeral });
        }
    }
];

module.exports = { routes, validateAccountInput };
