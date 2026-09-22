const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');

const { commandDefinitions } = require('../../src/discord/commands/definitions');
const { createRoutes } = require('../../src/discord/routes');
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

    test('includes the setup steps', async () => {
        const text = textOf((await helpEmbed()).payload);
        assert.match(text, /Getting started/);
        assert.match(text, /Channel/);
        assert.match(text, /Start Date/);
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
