const { EmbedBuilder } = require('discord.js');

const ADMIN_MARK = '🔒';
const FIELD_LIMIT = 1024;

// Which section each command is listed under. A command missing from here still
// appears, under "Other" — help must never quietly omit something the bot can do.
const GROUPS = [
    { key: 'general', title: 'ℹ️ General', commands: ['help'] },
    { key: 'reminders', title: '⏰ Reminders', commands: ['today'] },
    { key: 'setup', title: '⚙️ Server setup', commands: ['config'] },
    {
        key: 'accounts',
        title: '🎮 Kingshot accounts',
        commands: ['register', 'accounts', 'edit-account', 'remove-account']
    },
    { key: 'giftcodes', title: '🎁 Gift codes', commands: ['giftcodes', 'redeem', 'giftcode-status'] },
    { key: 'other', title: '📋 Other', commands: [] }
];

// The first four steps a new server has to take. Ordered by what breaks without
// it: no channel means nothing is scheduled at all.
const SETUP_STEPS = [
    '**1.** `/config` → **📢 Channel** — where reminders are posted. Without this, nothing is scheduled.',
    '**2.** `/config` → **🏷️ Role** — who gets pinged. Defaults to `@everyone`.',
    '**3.** `/config` → **➕ Add Event** — and set **📅 Start Date** for interval events, or they never fire.',
    '**4.** Members run `/register`, then `/redeem` to use a gift code.'
];

// Commands whose route demands Manage Server. Read from the route table rather
// than repeated here, so help can't disagree with what the bot enforces.
function adminCommands(routes) {
    return new Set(
        routes
            .filter(r => r.kind === 'command' && r.permission === 'ManageGuild' && typeof r.match === 'string')
            .map(r => r.match)
    );
}

function groupFor(name) {
    return GROUPS.find(g => g.commands.includes(name)) ?? GROUPS[GROUPS.length - 1];
}

function line(definition, admins) {
    const mark = admins.has(definition.name) ? ` ${ADMIN_MARK}` : '';
    return `\`/${definition.name}\`${mark} — ${definition.description}`;
}

// Keeps a field inside Discord's 1024-character limit, saying so rather than
// letting the send fail once the command list grows.
function fit(lines) {
    const text = lines.join('\n');
    if (text.length <= FIELD_LIMIT) return text;

    const kept = [];
    let used = 0;
    const notice = '\n…and more.';
    for (const l of lines) {
        if (used + l.length + 1 + notice.length > FIELD_LIMIT) break;
        kept.push(l);
        used += l.length + 1;
    }
    return kept.join('\n') + notice;
}

// The /help embed: every command, grouped and marked, plus how to get started.
function buildHelp(definitions, routes) {
    const admins = adminCommands(routes);

    const grouped = new Map(GROUPS.map(g => [g.key, []]));
    for (const definition of definitions) {
        grouped.get(groupFor(definition.name).key).push(line(definition, admins));
    }

    const embed = new EmbedBuilder()
        .setTitle('🐻 BearTrapBot — help')
        .setColor(0x5865f2)
        .setDescription(
            'Event reminders and Kingshot gift codes for your alliance.\n' +
                `Commands marked ${ADMIN_MARK} need the **Manage Server** permission.`
        );

    for (const group of GROUPS) {
        const lines = grouped.get(group.key);
        if (lines.length) embed.addFields({ name: group.title, value: fit(lines) });
    }

    embed.addFields({ name: '🚀 Getting started', value: fit(SETUP_STEPS) });
    embed.setFooter({ text: 'Times are UTC. Full documentation is in the repository README.' });

    return embed;
}

module.exports = { buildHelp, GROUPS, ADMIN_MARK };
