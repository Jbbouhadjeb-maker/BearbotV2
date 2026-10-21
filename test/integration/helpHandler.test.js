const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');

const { commandDefinitions } = require('../../src/discord/commands/definitions');
const { createRoutes } = require('../../src/discord/routes');
const { expandSeedSet } = require('../../src/domain/catalog');
const { countGroups } = require('../../src/domain/eventGroups');
const { MAX_SANCTUARY_BATTLES } = require('../../src/config/constants');
const { resetConfig } = require('../../src/domain/setup');
const { ADMIN_MARK, buildHelp } = require('../../src/discord/ui/help');
const { createHarness } = require('../helpers/routeHarness');

const helpEmbed = async ({ admin = false } = {}) => {
    const h = createHarness();
    const i = await h.send({ kind: 'command', name: 'help', admin });
    return { interaction: i, payload: i.calls[0].payload };
};

// Everything the embed renders, as one string — the fields hold the command list.
const textOf = payload => {
    const embed = payload.embeds[0].data;
    return [embed.description, ...embed.fields.map(f => `${f.name}\n${f.value}`), embed.footer?.text]
        .filter(Boolean)
        .join('\n');
};

describe('/help', () => {
    test('lists every registered command', async () => {
        const { payload } = await helpEmbed();
        const text = textOf(payload);

        for (const { name } of commandDefinitions) {
            assert.ok(text.includes(`\`/${name}\``), `/help omits /${name}`);
        }
    });

    // The point of generating help from the route table: it cannot claim a
    // command is open when the router demands Manage Server, or the reverse.
    test('admin markers match what the router actually enforces', async () => {
        const { payload } = await helpEmbed();
        const text = textOf(payload);
        const routes = createRoutes({});

        for (const { name } of commandDefinitions) {
            const route = routes.find(r => r.kind === 'command' && r.match === name);
            assert.ok(route, `no route for /${name}`);
            const markedAdmin = text.includes(`\`/${name}\` ${ADMIN_MARK}`);
            assert.equal(
                markedAdmin,
                route.permission === 'ManageGuild',
                `/${name}: help says ${markedAdmin ? 'admin-only' : 'open'}, router says the opposite`
            );
        }
    });

    test('shows the same list to members and admins', async () => {
        const asMember = textOf((await helpEmbed({ admin: false })).payload);
        const asAdmin = textOf((await helpEmbed({ admin: true })).payload);
        assert.equal(asMember, asAdmin, 'nothing is hidden from members');
    });

    test('replies ephemerally', async () => {
        const { payload } = await helpEmbed();
        assert.equal(payload.flags, MessageFlags.Ephemeral);
    });

    // `/setup` asks for everything in order, so getting started is one command now
    // rather than the six-step tour of /config buttons help used to print.
    test('getting started points at /setup first', async () => {
        const text = textOf((await helpEmbed()).payload);

        assert.match(text, /Getting started/);
        assert.match(text, /\*\*1\.\*\* `\/setup`/, 'the guided flow is step one');
        assert.match(text, /`\/config` holds the same settings/, 'and the manual route is still offered');
    });

    // `/setup` is the command a new server needs most. It was landing in "Other",
    // because the grouping map listed only /config under server setup.
    test('and /setup is grouped with server setup, not left under Other', async () => {
        const { payload } = await helpEmbed();
        const fields = payload.embeds[0].data.fields;

        const setup = fields.find(f => f.name.includes('Server setup'));
        assert.match(setup.value, /`\/setup`/);
        assert.equal(
            fields.find(f => f.name.includes('Other')),
            undefined,
            'nothing is left over'
        );
    });

    describe('explaining the parts a command list cannot', () => {
        test('where events come from, and that the standard ones can be removed', async () => {
            const text = textOf((await helpEmbed()).payload);

            assert.match(text, /Standard Events/, 'the control that adds them');
            assert.match(text, /removes it again/, 'and that it is reversible');
            assert.match(text, /never touches an event you built/);
            assert.match(text, /already using the bot keeps its own events/, 'the promise to existing servers');
        });

        test('the officer forms, and that the two kinds behave differently', async () => {
            const text = textOf((await helpEmbed()).payload);

            assert.match(text, /officer channel/);
            assert.match(text, /asked every round/, 'the per-occurrence ones');
            assert.match(text, /asked once/, 'and the one that settles');
            assert.match(text, /Members are told the moment a form is answered/);
            assert.match(text, /stay quiet rather than firing at an hour nobody chose/);
        });

        // The complaint that prompted this: you could not find out that 📚 also
        // removes, or what ⚠️ Reset clears, without pressing them. A confirm
        // screen is too late to be documentation.
        test('what the buttons whose labels do not give them away actually do', async () => {
            const text = textOf((await helpEmbed()).payload);

            assert.match(text, /Reminder Lead/);
            assert.match(text, /Ping @everyone/, 'picking a role is not one-way');
            assert.match(text, /Reset server/);
        });

        // Reset hands back a fresh standard list, so a server running only its own
        // events comes out of it with the catalog it had deliberately not taken.
        test('and that Reset deletes your own events and restores the standard ones', async () => {
            const text = textOf((await helpEmbed()).payload);
            const reset = resetConfig({ channelId: 'c', events: [{ id: 'mine' }] });

            assert.equal(reset.channelId, undefined, 'the premise: settings go');
            assert.ok(
                reset.events.some(ev => ev.presetKey),
                'and the standard list comes back'
            );
            assert.ok(!reset.events.some(ev => ev.id === 'mine'), 'while a hand-built event does not');

            assert.match(text, /deletes the events you added yourself/);
            assert.match(text, /fresh copy of the standard list back/);
            assert.match(text, /accounts and gift codes survive/i);
        });

        test('the rotation, and the daily summary', async () => {
            const text = textOf((await helpEmbed()).payload);

            assert.match(text, /four-week cycle/);
            assert.match(text, /Rotation Week/);
            assert.match(text, /Daily Summary/);
            assert.match(text, /blank turns it off/);
        });

        // The reason these are counted from the catalog rather than written down:
        // a number in prose goes stale silently the first time the catalog changes.
        test('and every figure it quotes is read from the catalog', async () => {
            const text = textOf((await helpEmbed()).payload);
            const seed = expandSeedSet();
            const live = countGroups(seed.filter(ev => ev.enabled && ev.notify === 'reminder'));

            assert.match(text, new RegExp(`all ${countGroups(seed)} are added`));
            assert.match(text, new RegExp(`${live} run at hours the game fixes`));
            assert.match(text, new RegExp(`up to ${MAX_SANCTUARY_BATTLES}`));

            // Named rather than numbered, and the names come from the catalog too.
            for (const ev of seed.filter(e => e.notify === 'prompt')) {
                const name = ev.name.split(' — ')[0];
                assert.ok(text.includes(name), `/help does not mention the ${name} form`);
            }
        });

        // It used to promise "nothing will be sent before then", which the catalog
        // contradicts: the game fixes some hours, so those phases arrive live.
        test('and does not promise a silence the bot will not keep', async () => {
            const text = textOf((await helpEmbed()).payload);

            assert.match(text, /start sending straight away/);
            assert.doesNotMatch(text, /nothing will be sent/);
        });
    });

    test('a command missing from the grouping map still appears', () => {
        const embed = buildHelp([{ name: 'brand-new', description: 'Not in any group yet' }], []).data;
        const text = embed.fields.map(f => `${f.name}\n${f.value}`).join('\n');
        assert.ok(text.includes('`/brand-new`'), 'ungrouped commands must not vanish');
    });

    test('stays inside Discord embed limits', () => {
        const routes = createRoutes({});
        const embed = buildHelp(commandDefinitions, routes).data;

        assert.ok(embed.fields.length <= 25, 'too many fields');
        for (const field of embed.fields) {
            assert.ok(field.value.length <= 1024, `field "${field.name}" exceeds 1024 characters`);
        }
        const total = JSON.stringify(embed).length;
        assert.ok(total <= 6000, `embed is ${total} characters`);
    });

    test('truncates a group rather than exceeding the field limit', () => {
        const many = Array.from({ length: 200 }, (_, i) => ({
            name: `today-${i}`,
            description: 'A command with a reasonably long description to fill the field quickly'
        }));
        const embed = buildHelp(many, []).data;
        for (const field of embed.fields) {
            assert.ok(field.value.length <= 1024, 'field overflowed');
        }
        assert.match(embed.fields.map(f => f.value).join('\n'), /and more/);
    });
});
