const { ApplicationCommandOptionType } = require('discord.js');

const STRING = ApplicationCommandOptionType.String;

// Single source of truth for slash-command definitions.
const commandDefinitions = [
    { name: 'help', description: 'What this bot can do, and how to set it up' },
    { name: 'config', description: 'Events, channels and every other setting for this server' },
    { name: 'setup', description: 'Walk through what this server still needs, one thing at a time' },
    { name: 'today', description: "Show today's and tomorrow's reminders (UTC)" },
    {
        name: 'register',
        description: 'Register a Kingshot account',
        options: [
            { name: 'player_id', type: STRING, description: 'Kingshot Player ID', required: true },
            { name: 'kingdom', type: STRING, description: 'Kingdom number', required: true },
            { name: 'name', type: STRING, description: 'Account name (optional)', required: false }
        ]
    },
    { name: 'accounts', description: 'List your registered Kingshot accounts' },
    {
        name: 'remove-account',
        description: 'Remove a Kingshot account',
        options: [{ name: 'account_id', type: STRING, description: 'Account ID to remove', required: true }]
    },
    {
        name: 'edit-account',
        description: 'Edit a Kingshot account',
        options: [{ name: 'account_id', type: STRING, description: 'Account ID to edit', required: true }]
    },
    { name: 'giftcodes', description: 'View discovered Kingshot gift codes' },
    {
        name: 'redeem',
        description: 'Redeem a gift code on your accounts',
        options: [{ name: 'code', type: STRING, description: 'The gift code to redeem', required: true }]
    },
    { name: 'giftcode-status', description: 'View gift code scanner status (admin only)' }
];

module.exports = { commandDefinitions };
