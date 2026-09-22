const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('discord.js');

const { createHarness } = require('../helpers/routeHarness');
const { onlyCall, toJSON } = require('../helpers/fakeInteraction');

const register = (options, userId = 'user-1') => ({ kind: 'command', name: 'register', userId, options });
const editModal = (accountId, fields, userId = 'user-1') => ({
    kind: 'modal',
    customId: `kingshot_edit_account:${accountId}`,
    userId,
    fields
});
const content = i => onlyCall(i).payload.content;

describe('/register', () => {
    test('registers an account for the caller', async () => {
        const h = createHarness();
        const i = await h.send(register({ player_id: ' 123456789 ', kingdom: '0042', name: 'Main' }));

        const { payload } = onlyCall(i);
        assert.equal(payload.flags, MessageFlags.Ephemeral);
        const embed = toJSON(payload.embeds[0]);
        assert.equal(embed.title, '✅ Account Registered');
        assert.deepEqual(
            embed.fields.map(f => [f.name, f.value]),
            [
                ['Name', 'Main'],
                ['Player ID', '123456789'],
                ['Kingdom', '42']
            ]
        );
        assert.deepEqual(
            (await h.ctx.accounts.getUserAccounts('user-1')).map(a => [a.playerId, a.kingdom, a.name]),
            [['123456789', '42', 'Main']]
        );
    });

    test('name is optional and defaults to "Account N"', async () => {
        const h = createHarness();
        await h.send(register({ player_id: '1', kingdom: '1' }));
        await h.send(register({ player_id: '2', kingdom: '1' }));
        assert.deepEqual(
            (await h.ctx.accounts.getUserAccounts('user-1')).map(a => a.name),
            ['Account 1', 'Account 2']
        );
    });

    for (const [options, expected] of [
        [{ player_id: 'abc', kingdom: '1' }, '❌ Player ID must contain only digits.'],
        [{ player_id: '1', kingdom: '0' }, '❌ Kingdom must be between 1 and 9999.'],
        [{ player_id: '1', kingdom: '1', name: 'x'.repeat(51) }, '❌ Account name is too long (max 50 characters).']
    ]) {
        test(`rejects invalid input: ${expected}`, async () => {
            const h = createHarness();
            const i = await h.send(register(options));
            assert.equal(content(i), expected);
            assert.equal((await h.ctx.accounts.getUserAccounts('user-1')).length, 0);
        });
    }

    test('enforces KINGSHOT_MAX_ACCOUNTS', async () => {
        const h = createHarness({ envVars: { KINGSHOT_MAX_ACCOUNTS: '2' } });
        await h.send(register({ player_id: '1', kingdom: '1' }));
        await h.send(register({ player_id: '2', kingdom: '1' }));
        const i = await h.send(register({ player_id: '3', kingdom: '1' }));
        assert.equal(content(i), "❌ You've reached the account limit (2).");
    });

    test('rejects a Player ID the caller already registered', async () => {
        const h = createHarness();
        await h.send(register({ player_id: '1', kingdom: '1' }));
        const i = await h.send(register({ player_id: '1', kingdom: '2' }));
        assert.equal(content(i), '❌ This Player ID is already registered to your account.');
    });

    test('rejects a Player ID registered by someone else', async () => {
        const h = createHarness();
        await h.send(register({ player_id: '1', kingdom: '1' }, 'other-user'));
        const i = await h.send(register({ player_id: '1', kingdom: '1' }));
        assert.match(content(i), /already associated with another Discord account/);
    });
});

describe('/accounts', () => {
    test('explains how to register when empty', async () => {
        const h = createHarness();
        const i = await h.send({ kind: 'command', name: 'accounts' });
        assert.equal(content(i), '🎮 You have no registered Kingshot accounts. Use `/register` to add one!');
    });

    test("lists only the caller's accounts", async () => {
        const h = createHarness();
        const mine = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        await h.ctx.accounts.addAccount('other-user', '222', '2', 'Theirs');

        const i = await h.send({ kind: 'command', name: 'accounts' });
        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        assert.deepEqual(embed.fields, [
            { name: '1. Main', value: `Player ID: \`111\`\nKingdom: \`1\`\nID: \`${mine.id}\``, inline: false }
        ]);
    });
});

describe('/remove-account', () => {
    test('removes the account', async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        const i = await h.send({ kind: 'command', name: 'remove-account', options: { account_id: acc.id } });
        assert.equal(content(i), '🗑️ Removed account **Main** (Player ID: 111)');
        assert.equal((await h.ctx.accounts.getUserAccounts('user-1')).length, 0);
    });

    test("cannot remove someone else's account", async () => {
        const h = createHarness();
        const theirs = await h.ctx.accounts.addAccount('other-user', '111', '1', 'Theirs');
        const i = await h.send({ kind: 'command', name: 'remove-account', options: { account_id: theirs.id } });
        assert.equal(content(i), '❌ Account not found.');
        assert.equal((await h.ctx.accounts.getUserAccounts('other-user')).length, 1);
    });
});

describe('/edit-account', () => {
    test('opens a modal pre-filled with the account', async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '7', 'Main');
        const i = await h.send({ kind: 'command', name: 'edit-account', options: { account_id: acc.id } });
        const modal = toJSON(onlyCall(i).payload);
        assert.equal(modal.custom_id, `kingshot_edit_account:${acc.id}`);
        assert.deepEqual(
            modal.components.map(r => [r.components[0].custom_id, r.components[0].value]),
            [
                ['name', 'Main'],
                ['player_id', '111'],
                ['kingdom', '7']
            ]
        );
    });

    test('unknown account', async () => {
        const h = createHarness();
        const i = await h.send({ kind: 'command', name: 'edit-account', options: { account_id: 'nope' } });
        assert.equal(content(i), '❌ Account not found.');
    });
});

describe('edit-account modal', () => {
    test('updates the account', async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        const i = await h.send(editModal(acc.id, { name: 'Farm', player_id: '222', kingdom: '9' }));

        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        assert.equal(embed.title, '✅ Account Updated');
        const updated = await h.ctx.accounts.findAccount('user-1', acc.id);
        assert.deepEqual([updated.name, updated.playerId, updated.kingdom], ['Farm', '222', '9']);
    });

    test('blank name keeps the current name; unchanged Player ID is allowed', async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        await h.send(editModal(acc.id, { name: '  ', player_id: '111', kingdom: '2' }));
        const updated = await h.ctx.accounts.findAccount('user-1', acc.id);
        assert.deepEqual([updated.name, updated.playerId, updated.kingdom], ['Main', '111', '2']);
    });

    test('rejects invalid input', async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        const i = await h.send(editModal(acc.id, { name: '', player_id: '12a', kingdom: '1' }));
        assert.equal(content(i), '❌ Player ID must contain only digits.');
    });

    test('rejects a Player ID already on another of my accounts', async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        await h.ctx.accounts.addAccount('user-1', '222', '1', 'Farm');
        const i = await h.send(editModal(acc.id, { name: '', player_id: '222', kingdom: '1' }));
        assert.equal(content(i), '❌ This Player ID is already registered to your account.');
    });

    test("rejects a Player ID on someone else's account", async () => {
        const h = createHarness();
        const acc = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        await h.ctx.accounts.addAccount('other-user', '222', '1', 'Theirs');
        const i = await h.send(editModal(acc.id, { name: '', player_id: '222', kingdom: '1' }));
        assert.equal(content(i), '❌ This Player ID is already associated with another Discord account.');
    });

    test("cannot edit someone else's account", async () => {
        const h = createHarness();
        const theirs = await h.ctx.accounts.addAccount('other-user', '111', '1', 'Theirs');
        const i = await h.send(editModal(theirs.id, { name: 'Mine now', player_id: '111', kingdom: '1' }));
        assert.equal(content(i), '❌ Account not found.');
        assert.equal((await h.ctx.accounts.findAccount('other-user', theirs.id)).name, 'Theirs');
    });
});
