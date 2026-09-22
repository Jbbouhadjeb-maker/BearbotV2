// The same behavioural contract runs against the SQLite repositories and the in-memory
// fakes used by handler tests, so the fakes cannot silently drift from production behaviour.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createAccountsRepo } = require('../../src/storage/repos/accounts');
const { createGiftCodesRepo } = require('../../src/storage/repos/giftCodes');
const { createMemoryAccounts } = require('../helpers/fakeContext');
const { openTestDb } = require('../helpers/testDb');

const accountImplementations = {
    sqlite: () => createAccountsRepo(openTestDb()),
    memoryFake: () => createMemoryAccounts()
};

for (const [label, create] of Object.entries(accountImplementations)) {
    describe(`account storage contract: ${label}`, () => {
        test('starts empty', async () => {
            const store = create();
            assert.deepEqual(await store.getUserAccounts('u1'), []);
            assert.equal(await store.findAccountByPlayerId('1'), null);
        });

        test('adds accounts with generated ids, default names and timestamps', async () => {
            const store = create();
            const a = await store.addAccount('u1', '111', '1', 'Main');
            const b = await store.addAccount('u1', '222', '2');
            assert.equal(a.name, 'Main');
            assert.equal(b.name, 'Account 2');
            assert.notEqual(a.id, b.id);
            assert.ok(Date.parse(a.createdAt) && Date.parse(a.updatedAt));
            assert.deepEqual(
                (await store.getUserAccounts('u1')).map(x => x.playerId),
                ['111', '222']
            );
            assert.deepEqual(await store.getUserAccounts('u2'), []);
        });

        test('finds by owner + id and by Player ID across users', async () => {
            const store = create();
            const a = await store.addAccount('u1', '111', '1', 'Main');
            assert.equal((await store.findAccount('u1', a.id)).playerId, '111');
            assert.equal(await store.findAccount('u2', a.id), null);
            assert.equal(await store.findAccount('u1', 'missing'), null);

            const found = await store.findAccountByPlayerId('111');
            assert.equal(found.discordUserId, 'u1');
            assert.equal(found.account.id, a.id);
        });

        test('updates fields and bumps updatedAt', async () => {
            const store = create();
            const a = await store.addAccount('u1', '111', '1', 'Main');
            await new Promise(r => setTimeout(r, 5));
            const updated = await store.updateAccount('u1', a.id, { name: 'Farm', kingdom: '9' });
            assert.equal(updated.name, 'Farm');
            assert.equal(updated.kingdom, '9');
            assert.ok(updated.updatedAt > a.updatedAt);
            assert.equal((await store.findAccount('u1', a.id)).name, 'Farm');
            assert.equal(await store.updateAccount('u1', 'missing', { name: 'x' }), null);
            assert.equal(await store.updateAccount('u2', a.id, { name: 'x' }), null);
        });

        test('removes only the owner’s account', async () => {
            const store = create();
            const a = await store.addAccount('u1', '111', '1', 'Main');
            assert.equal(await store.removeAccount('u2', a.id), false);
            assert.equal(await store.removeAccount('u1', 'missing'), false);
            assert.equal(await store.removeAccount('u1', a.id), true);
            assert.deepEqual(await store.getUserAccounts('u1'), []);
        });

        test('returned objects are copies-or-reloads, not live references', async () => {
            const store = create();
            const a = await store.addAccount('u1', '111', '1', 'Main');
            a.name = 'mutated';
            (await store.getUserAccounts('u1'))[0].name = 'mutated too';
            assert.equal((await store.findAccount('u1', a.id)).name, 'Main');
        });
    });
}

describe('accounts repo: Player ID uniqueness', () => {
    test('the same Player ID cannot be registered twice', async () => {
        const repo = createAccountsRepo(openTestDb());
        await repo.addAccount('u1', '111', '1', 'Main');
        await assert.rejects(() => repo.addAccount('u2', '111', '1', 'Stolen'), /UNIQUE/);
    });
});

describe('gift codes repo', () => {
    test('upsert reports whether the code is new and normalises it', async () => {
        const repo = createGiftCodesRepo(openTestDb());

        const first = await repo.upsert(' gift2026 ', { source: 'kingshot-website', sourceUrl: 'https://x' });
        assert.equal(first.inserted, true);
        assert.equal(first.code.code, 'GIFT2026');
        assert.equal(first.code.status, 'new');
        assert.deepEqual(first.code.redeemResults, {});

        const again = await repo.upsert('GIFT2026', { source: 'discord' });
        assert.equal(again.inserted, false, 'a code seen twice is not new');
        assert.equal(again.code.source, 'kingshot-website', 'the first source is kept');
        assert.ok(again.code.lastSeenAt >= first.code.lastSeenAt);
    });

    test('reads, status updates and redeem attempts', async () => {
        const repo = createGiftCodesRepo(openTestDb());
        await repo.upsert('GIFT2026', { source: 'kingshot-website' });

        assert.equal((await repo.get('gift2026')).code, 'GIFT2026');
        assert.equal(await repo.get('missing'), null);

        assert.equal((await repo.updateStatus('GIFT2026', 'expired')).status, 'expired');
        assert.equal(await repo.updateStatus('missing', 'expired'), null);

        const recorded = await repo.recordAttempt('GIFT2026', '111', '1', { status: 'success', message: 'ok' });
        assert.deepEqual(
            { ...recorded.redeemResults['111_1'], timestamp: undefined },
            { playerId: '111', kingdom: '1', status: 'success', message: 'ok', timestamp: undefined }
        );
        assert.equal(await repo.recordAttempt('missing', '1', '1', { status: 'success' }), null);

        // A second attempt for the same account overwrites the first.
        const retried = await repo.recordAttempt('GIFT2026', '111', '1', { status: 'failed', message: 'nope' });
        assert.equal(retried.redeemResults['111_1'].status, 'failed');
        assert.equal(Object.keys(retried.redeemResults).length, 1);

        assert.deepEqual(Object.keys(await repo.list()), ['GIFT2026']);
    });
});
