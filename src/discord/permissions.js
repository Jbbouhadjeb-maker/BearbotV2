const { PermissionFlagsBits } = require('discord.js');

// Whether the bot can actually do what a server has told it to.
//
// A private officer channel is a perfectly good choice — it is just a channel
// with @everyone denied View Channel — but only if the bot has been let in. The
// failure is otherwise badly timed and nearly invisible: a form due at 00:00 on
// registration day throws a fortnight after the channel was chosen, and the only
// trace is an ops alert.
//
// One failure produces no error at all. `<@&leaders>` notifies nobody unless the
// role is mentionable or the bot holds "Mention @everyone, @here and All Roles".
// The mention still renders as a blue pill, so it looks entirely correct.
//
// Everything read here comes with the Guilds intent the bot already has: channel
// overwrites, its own member, and the role cache. Nothing new is asked of the
// server.

// In the order they bite: without ViewChannel the fetch fails outright, so the
// rest never get a chance to.
const NEEDED = [
    ['ViewChannel', 'View Channel'],
    ['SendMessages', 'Send Messages'],
    // Digests, forms and announcements are all embeds; Discord rejects the send.
    ['EmbedLinks', 'Embed Links']
];

function channelProblem(guild, me, { id, label }) {
    const channel = guild.channels?.cache?.get(id);
    if (!channel) return { label, channelId: id, gone: true, missing: [] };

    const perms = channel.permissionsFor(me);
    if (!perms) return null; // nothing knowable; say nothing rather than guess

    const missing = NEEDED.filter(([flag]) => !perms.has(PermissionFlagsBits[flag])).map(([, name]) => name);
    return missing.length ? { label, channelId: id, gone: false, missing } : null;
}

// A ping that reaches nobody. Reported separately because nothing fails: the
// message sends, looks right, and is silent.
//
// Checked against the channel the mention is used in, not the guild, because
// "Mention @everyone, @here and All Roles" can be granted or denied per channel —
// a bot allowed to ping in one place may be silent in another.
function mentionProblem(guild, me, { roleId, channelId, label }) {
    if (!channelId) return null; // nowhere to mention yet

    const perms = guild.channels?.cache?.get(channelId)?.permissionsFor(me);
    if (perms?.has(PermissionFlagsBits.MentionEveryone)) return null; // may ping anything here

    // No role configured, so the bot falls back to @everyone — which needs that
    // same permission. Without it the text renders and notifies nobody.
    if (!roleId) return { label, everyone: true, channelId, missing: [] };

    const role = guild.roles?.cache?.get(roleId);
    if (!role || role.mentionable) return null;
    return { label, roleId, silentMention: true, missing: [] };
}

// Everything wrong with where this guild has pointed the bot.
//
// Returns [] on any failure rather than throwing: this feeds the /config panel,
// and a diagnostic that breaks the screen it diagnoses is worse than none.
function checkRouting(guild, config = {}) {
    try {
        const me = guild?.members?.me;
        if (!guild || !me) return [];

        const channels = [
            { id: config.channelId, label: 'Reminder channel' },
            { id: config.leaderChannelId, label: 'Officer channel' }
        ].filter(c => c.id);

        // Each mention is checked in the channel it is actually used in. The
        // officer digest falls back to the reminder channel when no officer one
        // is set, which is where its ping would land.
        //
        // With neither an officer role nor an officer channel, leader phases ping
        // exactly as member ones do — so checking them separately would report
        // the same problem twice under two names.
        const mentions = [{ roleId: config.mentionRole, channelId: config.channelId, label: 'Mention role' }];

        if (config.leaderRole || config.leaderChannelId) {
            mentions.push({
                roleId: config.leaderRole,
                channelId: config.leaderChannelId || config.channelId,
                label: 'Leaders role'
            });
        }

        return [
            ...channels.map(c => channelProblem(guild, me, c)),
            ...mentions.map(m => mentionProblem(guild, me, m))
        ].filter(Boolean);
    } catch {
        return [];
    }
}

// One line per problem, for the panel and for the reply that sets a channel.
function describeIssue(issue) {
    if (issue.gone) return `⚠️ **${issue.label}** — that channel no longer exists.`;
    if (issue.silentMention) {
        return (
            `⚠️ **${issue.label}** — <@&${issue.roleId}> is not mentionable, so pings render but notify nobody. ` +
            'Turn on "Allow anyone to @mention this role" in the role settings.'
        );
    }
    if (issue.everyone) {
        return (
            `⚠️ **${issue.label}** — no role is set, so I ping \`@everyone\`, but I lack ` +
            `**Mention @everyone, @here and All Roles** in <#${issue.channelId}>. ` +
            'Reminders and the daily summary will post without notifying anyone. Set a role, or grant that permission.'
        );
    }
    return `⚠️ **${issue.label}** — I cannot post in <#${issue.channelId}>. Missing: ${issue.missing.join(', ')}.`;
}

// Whether a particular setting is the one at fault, for marking a panel field.
const issueFor = (issues = [], label) => issues.find(i => i.label === label) ?? null;

// Somewhere to say hello on joining, before any channel has been configured.
//
// The system channel first, because that is Discord's designated place for join
// notices and posting there is expected rather than intrusive. Failing that, the
// first channel the bot can actually post in, by position, so the choice is the
// same every time rather than whatever the cache happens to yield.
function firstWritableChannel(guild) {
    try {
        const me = guild?.members?.me;
        if (!me) return null;

        const byPosition = [...(guild.channels?.cache?.values() ?? [])].sort(
            (a, b) => (a.position ?? 0) - (b.position ?? 0)
        );

        return (
            [guild.systemChannel, ...byPosition].find(channel => {
                if (!channel?.isTextBased?.()) return false;
                const perms = channel.permissionsFor(me);
                return NEEDED.every(([flag]) => perms?.has(PermissionFlagsBits[flag]));
            }) ?? null
        );
    } catch {
        return null;
    }
}

module.exports = { checkRouting, describeIssue, issueFor, firstWritableChannel, NEEDED };
