const { EmbedBuilder } = require('discord.js');

const { DEFAULT_DIGEST_TIMES, MAX_SANCTUARY_BATTLES } = require('../../config/constants');
const { expandSeedSet, inputScope } = require('../../domain/catalog');
const { countGroups } = require('../../domain/eventGroups');

const ADMIN_MARK = '🔒';
const FIELD_LIMIT = 1024;

// Which section each command is listed under. A command missing from here still
// appears, under "Other" — help must never quietly omit something the bot can do.
const GROUPS = [
    { key: 'general', title: 'ℹ️ General', commands: ['help'] },
    { key: 'reminders', title: '⏰ Reminders', commands: ['today'] },
    { key: 'setup', title: '⚙️ Server setup', commands: ['config', 'setup'] },
    {
        key: 'accounts',
        title: '🎮 Kingshot accounts',
        commands: ['register', 'accounts', 'edit-account', 'remove-account']
    },
    { key: 'giftcodes', title: '🎁 Gift codes', commands: ['giftcodes', 'redeem', 'giftcode-status'] },
    { key: 'other', title: '📋 Other', commands: [] }
];

// Counted from the catalog rather than written down, for the same reason the admin
// marks are read from the route table: help that restates a number drifts from the
// bot the first time the catalog changes, and nothing fails when it does.
function catalogFacts() {
    const seed = expandSeedSet();
    return {
        presets: countGroups(seed),
        // Not all of them are dormant on arrival: the game fixes some hours, so
        // those phases are live immediately. Saying otherwise would promise a
        // silence the bot does not keep.
        live: countGroups(seed.filter(ev => ev.enabled && ev.notify === 'reminder')),
        ...splitForms(seed.filter(ev => ev.notify === 'prompt'))
    };
}

// The two kinds of form read the same on screen but behave differently, and saying
// so is the difference between help being true and nearly true.
//
// A `per_occurrence` time is voted on afresh each round, so its form comes back
// every cycle. Viking's hour is a `setup` input — the alliance settles it once, and
// once it is in, the form has nothing left to ask and stops appearing. Taken from
// the input's own scope so the split cannot rot as the catalog changes.
function splitForms(prompts) {
    const name = ev => ev.name.split(' — ')[0];
    const repeats = ev => (ev.collects || []).some(key => inputScope(ev.presetKey, key) === 'per_occurrence');

    return {
        everyRound: [...new Set(prompts.filter(repeats).map(name))],
        onceOnly: [...new Set(prompts.filter(ev => !repeats(ev)).map(name))]
    };
}

// `/setup` asks for everything, in order, and stops when nothing is left — so the
// getting-started section is one step rather than the six it used to list. The old
// list also told admins to go and find three times under "⏰ Needs a time", which
// is work the guided flow now does for them.
const SETUP_STEPS = [
    '**1.** `/setup` — walks through everything this server still needs, one question at a time, ' +
        'and says so when nothing is left. Most servers need nothing else.',
    '**2.** Members run `/register`, then `/redeem` to use a gift code.',
    '',
    '`/config` holds the same settings if you would rather set them directly, and always names ' +
        'what is still missing. Both routes write the same thing.'
];

// The parts of the bot a command list cannot explain: where events come from, why
// it asks leaders for some times, and what the rotation and the summary are. These
// were the whole of Phase 4 and `/help` described none of them.
function concepts({ presets, live, everyRound, onceOnly }) {
    return [
        {
            name: '📚 Where events come from',
            value:
                `**The standard Kingshot events** — all ${presets} are added when the bot joins. ` +
                `${live} run at hours the game fixes and start sending straight away; the rest wait ` +
                'until someone gives them a time.\n' +
                '**Your own** — `/config` → **➕ Add Event**, for anything your alliance runs itself.\n' +
                '`/config` → **📚 Standard Events** adds the standard list, or removes it again if you ' +
                'would rather keep only your own. Removing never touches an event you built.\n' +
                '_A server already using the bot keeps its own events and is never given the standard ' +
                'ones unasked._'
        },
        {
            name: '📝 Times only your leaders know',
            value:
                'Some times are decided by your alliance, not by the game, so the bot asks instead of ' +
                'guessing. It posts a form in your officer channel, and anyone with **Manage Server** ' +
                'can answer it.\n' +
                `**${everyRound.join('**, **')}** — asked every round, because the hour is voted on ` +
                'afresh each time.\n' +
                `**${onceOnly.join('**, **')}** — asked once. Once the hour is in, the form stops ` +
                'coming back.\n' +
                'Members are told the moment a form is answered. Correcting a time tells them again; ' +
                'submitting the same time does not.\n' +
                `Sanctuary asks how many battles first (up to ${MAX_SANCTUARY_BATTLES}) and sends one ` +
                'summary after the last, with how long is left to collect each reward.\n' +
                '_If nobody answers, those phases stay quiet rather than firing at an hour nobody chose._'
        },
        {
            // The buttons whose label does not give them away. Nobody should have to
            // press 📚 to find out it also removes, or ⚠️ to find out what it clears
            // — and a confirm screen is too late to be documentation.
            name: '🎛️ What the less obvious /config buttons do',
            value:
                '**📚 Standard Events** — adds the standard list, and **removes** it again when you ' +
                'already have it. That is the way back out, and it never touches events you added.\n' +
                '**⏱️ Reminder Lead** — how many minutes ahead a reminder arrives. One event can differ ' +
                'from the rest in **✏️ Edit Event**.\n' +
                '**📅 Start Date** — the day events that repeat on a fixed cycle, like Bear Trap, count ' +
                'from.\n' +
                '**🏷️ Role** — who member reminders ping. Picking a role is not one-way: the same ' +
                'screen has **↩️ Ping @everyone** to put it back.\n' +
                '**⚠️ Reset server** — clears every channel, role and time, **deletes the events you ' +
                'added yourself**, and puts a fresh copy of the standard list back. Player accounts and ' +
                'gift codes survive. It asks you to confirm first and lists all of this.'
        },
        {
            name: '🔄 The four-week rotation',
            value:
                'The game runs a four-week cycle, and `/config` → **🔄 Rotation Week** tells the bot ' +
                'which week this is. Without it, Swordland, King’s Castle, the KvK events and Viking ' +
                'never fire. An event whose week this is not simply waits for its own week — it is not ' +
                'missing, and `/today` and `/config` both say so.'
        },
        {
            name: '📅 Daily summary',
            value:
                'A rundown of what is running today, posted to your reminder channel at ' +
                `${DEFAULT_DIGEST_TIMES.join(', ')} UTC. ` +
                '`/config` → **📅 Daily Summary** changes those times, and submitting it blank ' +
                'turns it off. Timed reminders are unaffected either way.'
        }
    ];
}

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
            'Event reminders, officer forms and Kingshot gift codes for your alliance.\n' +
                `All times are UTC. Commands marked ${ADMIN_MARK} need the **Manage Server** permission.`
        );

    for (const group of GROUPS) {
        const lines = grouped.get(group.key);
        if (lines.length) embed.addFields({ name: group.title, value: fit(lines) });
    }

    // Getting started first: someone opening help on a fresh server wants the one
    // command that sorts it out, not four paragraphs about how it works.
    embed.addFields({ name: '🚀 Getting started', value: fit(SETUP_STEPS) });
    for (const field of concepts(catalogFacts())) {
        embed.addFields({ name: field.name, value: fit([field.value]) });
    }
    embed.setFooter({ text: 'Full documentation is in the repository README.' });

    return embed;
}

module.exports = { buildHelp, GROUPS, ADMIN_MARK };
