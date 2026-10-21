const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createRouter, DENIED_MESSAGE, ERROR_MESSAGE } = require('../../src/discord/router');
const { silentLogger } = require('../../src/lib/logger');
const { createHarness } = require('../helpers/routeHarness');
const { fakeInteraction } = require('../helpers/fakeInteraction');

const EVENT_ID = 'ev-1';
const GUILD = {
    'guild-1': {
        startDate: '2026-09-01',
        channelId: 'channel-1',
        mentionRole: null,
        timezone: 'UTC',
        events: [
            {
                id: EVENT_ID,
                name: 'Bear Trap',
                emoji: '🐻',
                type: 'daily',
                time: '12:00',
                lead: 10,
                intervalHours: 48,
                days: [],
                date: null,
                message: null,
                enabled: true
            }
        ]
    }
};

// A member's own account + a known gift code, so member flows can complete.
async function memberHarness() {
    const h = createHarness({ guilds: GUILD });
    const account = await h.ctx.accounts.addAccount('user-1', '123456', '1234', 'Main');
    h.ctx.giftCodes.codes.GIFT2026 = { code: 'GIFT2026', status: 'new', firstSeenAt: '2026-09-01T00:00:00Z' };
    return { ...h, account };
}

// Every admin-only interaction, with inputs that would succeed for an admin.
const ADMIN_ONLY = [
    { kind: 'command', name: 'config' },
    { kind: 'command', name: 'giftcode-status' },
    { kind: 'button', customId: 'evt_add' },
    { kind: 'button', customId: 'evt_edit' },
    { kind: 'button', customId: 'evt_remove' },
    { kind: 'button', customId: `evt:${EVENT_ID}:toggle` },
    { kind: 'button', customId: 'set_channel' },
    { kind: 'button', customId: 'set_role' },
    { kind: 'button', customId: 'set_start' },
    { kind: 'button', customId: 'start_today' },
    { kind: 'stringSelect', customId: 'evt_edit_select', values: [EVENT_ID] },
    { kind: 'stringSelect', customId: 'evt_remove_select', values: [EVENT_ID] },
    { kind: 'stringSelect', customId: `evt:${EVENT_ID}:lead`, values: ['5'] },
    { kind: 'channelSelect', customId: 'channel_select', values: ['channel-2'] },
    { kind: 'roleSelect', customId: 'role_select', values: ['role-2'] },
    { kind: 'modal', customId: 'evt_addmodal', fields: { name: 'X', time: '10:00', message: '' } },
    { kind: 'modal', customId: `evt:${EVENT_ID}:nametime`, fields: { name: 'X', time: '10:00', message: '' } }
];

describe('router permissions', () => {
    for (const spec of ADMIN_ONLY) {
        const label = spec.name || spec.customId;

        test(`member is denied: ${label}`, async () => {
            const h = await memberHarness();
            const before = structuredClone(h.ctx.guildConfigs.dump());
            const i = await h.send({ ...spec, admin: false });

            assert.equal(i.calls.length, 1);
            assert.equal(i.calls[0].method, 'reply');
            assert.equal(i.calls[0].payload.content, DENIED_MESSAGE);
            assert.deepEqual(h.ctx.guildConfigs.dump(), before, 'config must not change');
            assert.equal(h.ctx.scheduler.calls.length, 0);
        });

        test(`admin is allowed: ${label}`, async () => {
            const h = await memberHarness();
            const i = await h.send({ ...spec, admin: true });
            assert.equal(i.calls.length, 1);
            assert.notEqual(i.calls[0].payload?.content, DENIED_MESSAGE);
        });
    }

    // Regression for PRD bug #1: these used to hit the Manage Server gate.
    test('member can finish /redeem by selecting accounts', async () => {
        const h = await memberHarness();
        const i = await h.send({
            kind: 'stringSelect',
            customId: 'kingshot_redeem_select:GIFT2026',
            values: [h.account.id]
        });
        assert.equal(i.calls[0].method, 'reply');
        assert.ok(i.calls[0].payload.embeds, 'results embed expected');
        assert.deepEqual(h.ctx.redeemer.calls, [{ code: 'GIFT2026', playerId: '123456', kingdom: '1234' }]);
    });

    test('member can submit the edit-account modal', async () => {
        const h = await memberHarness();
        const i = await h.send({
            kind: 'modal',
            customId: `kingshot_edit_account:${h.account.id}`,
            fields: { name: 'Farm', player_id: '123456', kingdom: '99' }
        });
        assert.equal(i.calls[0].payload.embeds[0].data.title, '✅ Account Updated');
        assert.equal((await h.ctx.accounts.findAccount('user-1', h.account.id)).kingdom, '99');
    });

    for (const spec of [
        { kind: 'command', name: 'today' },
        { kind: 'command', name: 'register', options: { player_id: '777', kingdom: '1' } },
        { kind: 'command', name: 'accounts' },
        { kind: 'command', name: 'giftcodes' },
        { kind: 'command', name: 'redeem', options: { code: 'gift2026' } },
        { kind: 'command', name: 'edit-account', options: { account_id: 'acc-1' } },
        { kind: 'command', name: 'remove-account', options: { account_id: 'acc-1' } }
    ]) {
        test(`member is allowed: /${spec.name}`, async () => {
            const h = await memberHarness();
            const i = await h.send(spec);
            assert.equal(i.calls.length, 1);
            assert.notEqual(i.calls[0].payload?.content, DENIED_MESSAGE);
        });
    }
});

describe('router dispatch', () => {
    test('ignores DMs', async () => {
        const h = createHarness();
        const i = await h.send({ kind: 'command', name: 'today', guildId: null });
        assert.equal(i.calls.length, 0);
    });

    test('ignores interactions with no matching route', async () => {
        const h = createHarness();
        const i = await h.send({ kind: 'button', customId: 'something_unknown', admin: true });
        assert.equal(i.calls.length, 0);
    });

    test('matches on interaction kind as well as id', async () => {
        const h = createHarness({ guilds: GUILD });
        // "evt_add" is a button id; as a select menu it must not route.
        const i = await h.send({ kind: 'stringSelect', customId: 'evt_add', admin: true });
        assert.equal(i.calls.length, 0);
    });

    test('denied non-repliable interactions get no response', async () => {
        const h = createHarness();
        const i = await h.send({ kind: 'button', customId: 'evt_add', repliable: false });
        assert.equal(i.calls.length, 0);
    });

    test('a handler error before responding is reported with an ephemeral reply', async () => {
        const route = createRouter(
            [
                {
                    name: 'boom',
                    kind: 'button',
                    match: 'boom',
                    permission: null,
                    handle: () => Promise.reject(new Error('x'))
                }
            ],
            { logger: silentLogger }
        );
        const i = fakeInteraction({ kind: 'button', customId: 'boom' });
        await route(i, {});
        assert.equal(i.calls.length, 1);
        assert.equal(i.calls[0].method, 'reply');
        assert.equal(i.calls[0].payload.content, ERROR_MESSAGE);
    });

    test('a handler error after responding is reported with a follow-up', async () => {
        const route = createRouter(
            [
                {
                    name: 'late-boom',
                    kind: 'button',
                    match: 'late',
                    permission: null,
                    async handle(interaction) {
                        await interaction.reply({ content: 'working' });
                        throw new Error('x');
                    }
                }
            ],
            { logger: silentLogger }
        );
        const i = fakeInteraction({ kind: 'button', customId: 'late' });
        await route(i, {});
        assert.deepEqual(
            i.calls.map(c => c.method),
            ['reply', 'followUp']
        );
        assert.equal(i.calls[1].payload.content, ERROR_MESSAGE);
    });

    test('a failure while reporting an error does not throw', async () => {
        const route = createRouter(
            [
                {
                    name: 'boom',
                    kind: 'button',
                    match: 'boom',
                    permission: null,
                    handle: () => {
                        throw new Error('x');
                    }
                }
            ],
            { logger: silentLogger }
        );
        const i = fakeInteraction({ kind: 'button', customId: 'boom' });
        i.reply = async () => {
            throw new Error('interaction expired');
        };
        await assert.doesNotReject(route(i, {}));
    });

    test('supports RegExp matchers', async () => {
        let hit = false;
        const route = createRouter(
            [{ name: 're', kind: 'button', match: /^page_\d+$/, permission: null, handle: () => (hit = true) }],
            { logger: silentLogger }
        );
        await route(fakeInteraction({ kind: 'button', customId: 'page_3' }), {});
        assert.equal(hit, true);
    });

    test('rejects invalid route definitions', () => {
        const base = { name: 'r', kind: 'button', match: 'x', permission: null, handle() {} };
        assert.throws(() => createRouter([{ ...base, kind: 'reaction' }], { logger: silentLogger }), /unknown kind/);
        assert.throws(() => createRouter([{ ...base, permission: 'Admin' }], { logger: silentLogger }), /permission/);
        assert.throws(() => createRouter([{ ...base, handle: null }], { logger: silentLogger }), /handle/);
        assert.throws(() => createRouter([{ ...base, match: 42 }], { logger: silentLogger }), /match/);
    });

    test('every real route has a unique name', () => {
        const { createRoutes } = require('../../src/discord/routes');
        const names = createRoutes().map(r => r.name);
        assert.equal(new Set(names).size, names.length);
    });
});

// Discord allows THREE SECONDS for a first response and then discards the token.
// A route that talks to Discord before it answers can blow that — the officer form
// did, in production, and came back `10062 Unknown interaction`. `defer` acknowledges
// first, which turns three seconds into fifteen minutes.
describe('router deferral', () => {
    const base = { name: 'r', kind: 'button', match: 'go', permission: null };
    const press = () => fakeInteraction({ kind: 'button', customId: 'go' });

    test("defer: 'update' acknowledges before the handler runs", async () => {
        const seen = [];
        const route = createRouter([{ ...base, defer: 'update', handle: i => seen.push(i.calls.map(c => c.method)) }], {
            logger: silentLogger
        });

        const i = press();
        await route(i, {});

        assert.deepEqual(seen, [['deferUpdate']], 'the handler started already acknowledged');
    });

    test('a route without it is untouched', async () => {
        const seen = [];
        const route = createRouter([{ ...base, handle: i => seen.push(i.calls.length) }], { logger: silentLogger });

        await route(press(), {});

        assert.deepEqual(seen, [0], 'nothing was sent on its behalf');
    });

    // At startup like the other route fields, rather than on the first click.
    test('an unknown defer value is refused when the routes are built', () => {
        assert.throws(
            () => createRouter([{ ...base, defer: 'reply-ish', handle: () => {} }], { logger: silentLogger }),
            /unknown defer/
        );
    });

    // The deferral consumes the first response, so the error path has to follow up
    // instead of replying — otherwise a handler that throws leaves the user with
    // a spinner and no explanation.
    test('a handler that throws after deferring still explains itself', async () => {
        const route = createRouter(
            [
                {
                    ...base,
                    defer: 'update',
                    handle: () => {
                        throw new Error('boom');
                    }
                }
            ],
            { logger: silentLogger }
        );

        const i = press();
        await route(i, {});

        const told = i.calls.find(c => c.method === 'followUp');
        assert.equal(told?.payload.content, ERROR_MESSAGE);
    });
});
