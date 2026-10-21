const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');

const { groupEvents, isReady } = require('../../domain/eventGroups');
const { setupSteps } = require('../../domain/setup');

// What a server sees the moment the bot joins.
//
// Without this the bot seeds two dozen events, logs a line to a console nobody is
// reading, and waits — so the admin has no signal that anything happened and no
// reason to type /config. Saying nothing is how a bot gets forgotten between
// being invited and being set up.
//
// The steps are in dependency order and the message ends by saying what happens
// if the admin stops partway: nothing is sent. That is the honest summary, and it
// is better read here than discovered a week later.
function buildWelcome(config = {}) {
    const groups = groupEvents(config.events || [], config);
    const waiting = groups.reduce((n, g) => n + g.needsTime, 0);

    const embed = new EmbedBuilder()
        .setTitle('🐻 BearTrapBot is here')
        .setColor(0x5865f2)
        .setDescription(
            `I have added the **${groups.length} events** your alliance runs — Bear Trap, Swordland, ` +
                'Sanctuary, KvK and the rest. They are switched **off** until three things are done.'
        )
        .addFields(
            {
                name: '1️⃣  Where reminders go',
                value: '`/config` → **📢 Channel**\nNothing is sent anywhere until this is set.'
            },
            {
                name: '2️⃣  Which week the rotation is in',
                value:
                    '`/config` → **🔄 Rotation Week**\n' +
                    'The game runs on a four-week cycle. Without this, Swordland, ' +
                    "King's Castle and the KvK events never fire."
            },
            {
                name: `3️⃣  The ${waiting || 'few'} times only your alliance knows`
                    .replace('1 times', '1 time')
                    .slice(0, 256),
                value:
                    '`/config` → the events under **⏰ Needs a time**\n' +
                    'Your two Bear Trap runs and Viking. Everything else is either fixed by the game ' +
                    'or asked for on the day, in your officer channel.'
            },
            {
                name: '🔍 Checking your work',
                value:
                    '`/config` names anything still blocking, and `/today` lists what is coming. ' +
                    '`/help` has the rest.'
            }
        )
        .setFooter({ text: 'Every time is UTC — the same clock Kingshot runs on.' });

    // A button rather than only naming the commands: the three steps below are
    // the honest summary, but pressing one thing is a shorter path than reading
    // them and then finding /config.
    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('stp_begin')
                    .setLabel('Start setup')
                    .setEmoji('▶️')
                    .setStyle(ButtonStyle.Success)
            )
        ]
    };
}

// What a server sees when the bot is added back.
//
// A removal keeps the server's setup, so a re-add restores everything — which is
// right when a kick was accidental or done to fix permissions, but it used to
// happen in complete silence: the welcome is gated on the server having been
// seeded, and a returning server is not. So nobody could tell whether the old
// times had survived, or whether anything was running at all.
//
// It states what was kept rather than promising it, and the counts come from the
// same `groupEvents` and `setupSteps` every other screen reads, so it cannot claim
// something the panel denies.
function buildWelcomeBack(config = {}) {
    const groups = groupEvents(config.events || [], config);
    const live = groups.filter(isReady).length;
    const outstanding = setupSteps(config).length;

    const embed = new EmbedBuilder()
        .setTitle('🐻 BearTrapBot is back')
        .setColor(0x57f287)
        .setDescription('Your previous setup was kept, so nothing needs redoing.')
        .addFields(
            {
                name: '📢 Reminders go to',
                value: config.channelId ? `<#${config.channelId}>` : '_nowhere yet — no channel is set_'
            },
            {
                name: '✅ Running',
                value: `**${live}** of ${groups.length} events ${live === 1 ? 'is' : 'are'} set up and will fire as before.`
            }
        )
        .setFooter({ text: 'Every time is UTC — the same clock Kingshot runs on.' });

    if (outstanding) {
        embed.addFields({
            name: `⏰ Still outstanding — ${outstanding}`,
            value: 'The same questions as before. Pick up where you left off below.'
        });
    }

    // Only where there is something to press for. A finished server is told it is
    // finished and pointed at /config, rather than offered a flow with no steps.
    const components = outstanding
        ? [
              new ActionRowBuilder().addComponents(
                  new ButtonBuilder()
                      .setCustomId('stp_begin')
                      .setLabel(`Finish setup — ${outstanding} left`)
                      .setEmoji('▶️')
                      .setStyle(ButtonStyle.Success)
              )
          ]
        : [];

    if (!outstanding) {
        embed.addFields({
            name: '🔍 Checking your work',
            value: '`/config` to change anything, `/today` for what is coming.'
        });
    }

    return { embeds: [embed], components };
}

module.exports = { buildWelcome, buildWelcomeBack };
