const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');

const { findPreset, listIndex } = require('../../domain/catalog');
const { dependentsOf } = require('../../domain/events');
const { buildCustomId } = require('../customId');

// Discord allows five text inputs in one modal, so a form asking for more times
// than that asks in pages.
const PER_MODAL = 5;

// Does this form ask for a VARIABLE number of times?
//
// Sanctuary does: the alliance can hold several battles in a day and how many
// depends on registration, so the form asks how many before it asks when. A fixed
// form — Swordland's two legions, Viking's two hunts — knows already and goes
// straight to the modal.
const isVariable = prompt => (prompt.collects || []).some(key => listIndex(prompt.presetKey, key) !== null);

// How many times this form is asking for right now: what leaders committed to, or
// everything it collects when the list is fixed.
function askingFor(prompt) {
    if (!isVariable(prompt)) return (prompt.collects || []).length;
    return Number.isInteger(prompt.expectedCount) ? prompt.expectedCount : null;
}

const pageCount = count => Math.max(1, Math.ceil(count / PER_MODAL));

// The officer-facing form for times only a leader knows, and only on the day —
// which legion fights when, when the Sanctuary rally is.
//
// It is posted at the start of the day rather than at an hour someone chose,
// because the answer cannot exist earlier and every hour of delay is an hour
// members do not know what they are registering for.

// The human label for an input, from the catalog. Falls back to the key so a
// catalog entry missing a label is readable rather than blank.
function inputLabel(presetKey, inputKey) {
    return findPreset(presetKey)?.inputs?.find(i => i.key === inputKey)?.label ?? inputKey;
}

// What each collected input currently holds, in the order the form asks.
function answers(prompt, events) {
    const found = dependentsOf(prompt, events);
    return (prompt.collects || []).map(key => {
        const ev = found.find(d => d.timeSource === key);
        return {
            key,
            label: inputLabel(prompt.presetKey, key),
            // A dormant phase's time is the placeholder, which is not an answer.
            value: ev?.timeConfirmed ? ev.time : null,
            event: ev ?? null
        };
    });
}

// The message leaders see. Keeps its button after submission, so a mistyped
// hour is corrected in the same place it was entered rather than hunted for in
// /config.
function buildPromptMessage(prompt, events, { mention = '', setBy = null } = {}) {
    const rows = answers(prompt, events);
    const filled = rows.filter(r => r.value);

    const embed = new EmbedBuilder()
        .setTitle(`${prompt.emoji} ${prompt.name}`)
        .setColor(filled.length === rows.length ? 0x2ecc71 : 0xe67e22);

    if (filled.length === rows.length) {
        embed
            .setDescription('✅ Times set — members have been told.')
            .addFields({ name: 'Set to', value: rows.map(r => `**${r.label}** — ${r.value} UTC`).join('\n') });
        if (setBy) embed.setFooter({ text: `Set by ${setBy}` });
    } else {
        embed.setDescription(
            `⚡ Set ${rows.length === 1 ? 'the time' : 'the times'} below. ` +
                'Members are told as soon as you do, and the reminders are scheduled from it.\n' +
                '_Nothing is sent until then._'
        );
    }

    return {
        content: mention || undefined,
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(buildCustomId('pmt', prompt.id, 'open'))
                    .setLabel(filled.length === rows.length ? 'Change times' : 'Set times')
                    .setEmoji(filled.length === rows.length ? '✏️' : '🗳️')
                    .setStyle(filled.length === rows.length ? ButtonStyle.Secondary : ButtonStyle.Primary)
            )
        ]
    };
}

// `inSetup` switches only the custom IDs, so the guided flow and the officer form
// show the identical question and go through the identical writer. Everything else
// about them — the count step, the paging, the validation — is one piece of code.
const formId = (prompt, inSetup, ...parts) =>
    inSetup ? buildCustomId('stp', 'form', prompt.id, ...parts) : buildCustomId('pmt', prompt.id, ...parts);

// How many times are we setting? Asked first, and only where it varies.
//
// A step rather than five optional boxes, because the count is a real answer: it is
// what tells the bot which battles are not running this week, and so what it must
// stop chasing a time for.
function buildCountQuestion(prompt, max, { inSetup = false } = {}) {
    const embed = new EmbedBuilder()
        .setTitle(`${prompt.emoji} ${prompt.name}`)
        .setColor(0xe67e22)
        .setDescription(
            `How many **${listNoun(prompt)}** are you running?\n` +
                '_You will be asked for each time next. Pick again later to change it._'
        );

    const rows = [];
    for (let from = 1; from <= max; from += 5) {
        rows.push(
            new ActionRowBuilder().addComponents(
                Array.from({ length: Math.min(5, max - from + 1) }, (_, i) =>
                    new ButtonBuilder()
                        .setCustomId(formId(prompt, inSetup, 'count', String(from + i)))
                        .setLabel(String(from + i))
                        .setStyle(ButtonStyle.Primary)
                )
            )
        );
    }

    return { embeds: [embed], components: rows, flags: MessageFlags.Ephemeral };
}

// What the list is a list OF, for the count question to ask about: the generated
// inputs are "Battle 1" … "Battle 8", so the thing being counted is "battles".
// Taken from the input rather than the phase, because the phase is called "Set the
// battle time" and "how many set the battle time" is not a question.
function listNoun(prompt) {
    const first = (prompt.collects || []).find(key => listIndex(prompt.presetKey, key) !== null);
    const base = inputLabel(prompt.presetKey, first).replace(/\s+\d+$/, '');
    return `${base.toLowerCase()}s`;
}

// One short text input per collected time, pre-filled so reopening corrects
// rather than starts over.
//
// Paged at five, Discord's modal limit: a form asking for eight times asks for
// five and then three. Every field on a page is required — the count already said
// how many are coming, so a blank is a mistake rather than a signal.
function buildPromptModal(prompt, events, { count = askingFor(prompt), page = 1, inSetup = false } = {}) {
    const asking = count ?? (prompt.collects || []).length;
    const pages = pageCount(asking);
    const rows = answers(prompt, events).slice(0, asking);
    const slice = rows.slice((page - 1) * PER_MODAL, page * PER_MODAL);

    // The phase label rather than the full name, so the page marker is not what
    // gets cut off by Discord's 45-character title: "Sanctuary & Fortress — Set the
    // battle time (2/2)" truncated to "… (2".
    const label = prompt.name.split(' — ').at(-1);
    const marker = pages > 1 ? ` (${page}/${pages})` : '';
    const modal = new ModalBuilder()
        .setCustomId(formId(prompt, inSetup, 'set', String(asking), String(page)))
        .setTitle(`${label.slice(0, 45 - marker.length)}${marker}`);

    for (const row of slice) {
        modal.addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId(row.key)
                    .setLabel(`${row.label} (UTC)`.slice(0, 45))
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder('20:00')
                    .setValue(row.value ?? '')
            )
        );
    }
    return modal;
}

// Between pages: a modal cannot open another modal, so the page is saved and a
// button offers the rest.
function buildNextPage(prompt, { count, page, inSetup = false }) {
    const pages = pageCount(count);
    return {
        content: `✅ Saved ${Math.min(page * PER_MODAL, count)} of ${count}. ${count - page * PER_MODAL} to go.`,
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(formId(prompt, inSetup, 'page', String(count), String(page + 1)))
                    .setLabel(`Set the rest (${page + 1}/${pages})`)
                    .setEmoji('⏰')
                    .setStyle(ButtonStyle.Primary)
            )
        ],
        flags: MessageFlags.Ephemeral
    };
}

// What members are told the moment leaders answer. Carries the times, because
// knowing them is the reason this is announced at all.
function buildAnnouncement(prompt, events, mention) {
    const lines = answers(prompt, events)
        .filter(r => r.value)
        .map(r => `**${r.label}** — ${r.value} UTC`);

    const embed = new EmbedBuilder()
        .setTitle(`${prompt.emoji} ${prompt.name.split(' — ')[0]}`)
        .setColor(0x5865f2)
        .setDescription(prompt.message || 'Times are set.')
        .addFields({ name: '🕒 Times (UTC)', value: lines.join('\n') });

    return { content: mention, embeds: [embed] };
}

module.exports = {
    buildPromptMessage,
    buildPromptModal,
    buildCountQuestion,
    buildNextPage,
    buildAnnouncement,
    answers,
    inputLabel,
    isVariable,
    askingFor,
    pageCount,
    PER_MODAL
};
