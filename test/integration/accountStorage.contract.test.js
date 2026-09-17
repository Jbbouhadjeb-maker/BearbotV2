// The same behavioural contract runs against the real JSON storage and the in-memory fake
// used by handler tests, so the fake cannot silently drift from production behaviour.
const { after, before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createMemoryAccounts } = require('../helpers/fakeContext');

const originalCwd = process.cwd();
let tmpDir;

before(() => {
    // jsonStorage resolves ./data against the working directory.
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bearbot-accounts-'));
    process.chdir(tmpDir);
});

after(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function resetJsonStorage() {
    fs.rmSync(path.join(tmpDir, 'data'), { recursive: true, force: true });
    return require('../../src/storage/jsonStorage');
}

const implementations = {
    jsonStorage: resetJsonStorage,
    memoryFake: () => createMemoryAccounts()
};

for (const [label, create] of Object.entries(implementations)) {
    describe(`account storage contract: ${label}`, () => {
        test('starts empty', () => {
            const store = create();
            assert.deepEqual(store.getUserAccounts('u1'), []);
            assert.equal(store.findAccountByPlayerId('1'), null);
        });

        test('adds accounts with generated ids, default names and timestamps', () => {
            const store = create();
            const a = store.addAccount('u1', '111', '1', 'Main');
            const b = store.addAccount('u1', '222', '2');
            assert.equal(a.name, 'Main');
            assert.equal(b.name, 'Account 2');
            assert.notEqual(a.id, b.id);
            assert.ok(Date.parse(a.createdAt) && Date.parse(a.updatedAt));
            assert.deepEqual(
                store.getUserAccounts('u1').map(x => x.playerId),
                ['111', '222']
            );
            assert.deepEqual(store.getUserAccounts('u2'), []);
        });

        test('finds by owner + id and by Player ID across users', () => {
            const store = create();
            const a = store.addAccount('u1', '111', '1', 'Main');
            assert.equal(store.findAccount('u1', a.id).playerId, '111');
            assert.equal(store.findAccount('u2', a.id), null);
            assert.equal(store.findAccount('u1', 'missing') ?? null, null);

            const found = store.findAccountByPlayerId('111');
            assert.equal(found.discordUserId, 'u1');
            assert.equal(found.account.id, a.id);
        });

        test('updates fields and bumps updatedAt', async () => {
            const store = create();
            const a = store.addAccount('u1', '111', '1', 'Main');
            await new Promise(r => setTimeout(r, 5));
            const updated = store.updateAccount('u1', a.id, { name: 'Farm', kingdom: '9' });
            assert.equal(updated.name, 'Farm');
            assert.equal(updated.kingdom, '9');
            assert.ok(updated.updatedAt > a.updatedAt);
            assert.equal(store.findAccount('u1', a.id).name, 'Farm');
            assert.equal(store.updateAccount('u1', 'missing', { name: 'x' }), null);
            assert.equal(store.updateAccount('u2', a.id, { name: 'x' }), null);
        });

        test('removes only the owner’s account', () => {
            const store = create();
            const a = store.addAccount('u1', '111', '1', 'Main');
            assert.equal(store.removeAccount('u2', a.id), false);
            assert.equal(store.removeAccount('u1', 'missing'), false);
            assert.equal(store.removeAccount('u1', a.id), true);
            assert.deepEqual(store.getUserAccounts('u1'), []);
        });

        test('returned objects are copies-or-reloads, not live references', () => {
            const store = create();
            const a = store.addAccount('u1', '111', '1', 'Main');
            a.name = 'mutated';
            store.getUserAccounts('u1')[0].name = 'mutated too';
            assert.equal(store.findAccount('u1', a.id).name, 'Main');
        });
    });
}

describe('jsonStorage gift codes', () => {
    test('adds, re-sees, updates status and records redeem attempts', () => {
        const storage = resetJsonStorage();

        const first = storage.addOrUpdateGiftCode(' gift2026 ', { source: 'kingshot-website', sourceUrl: 'https://x' });
        assert.equal(first.code, 'GIFT2026');
        assert.equal(first.status, 'new');
        assert.deepEqual(first.redeemResults, {});

        const again = storage.addOrUpdateGiftCode('GIFT2026', { source: 'discord' });
        assert.equal(again.source, 'kingshot-website', 'first source is kept');
        assert.ok(again.lastSeenAt >= first.lastSeenAt);

        assert.equal(storage.getGiftCode('gift2026').code, 'GIFT2026');
        assert.equal(storage.getGiftCode('missing'), null);

        assert.equal(storage.updateGiftCodeStatus('GIFT2026', 'expired').status, 'expired');
        assert.equal(storage.updateGiftCodeStatus('missing', 'expired'), null);

        const recorded = storage.recordRedeemAttempt('GIFT2026', '111', '1', { status: 'success', message: 'ok' });
        assert.deepEqual(
            { ...recorded.redeemResults['111_1'], timestamp: undefined },
            { playerId: '111', kingdom: '1', status: 'success', message: 'ok', timestamp: undefined }
        );
        assert.equal(storage.recordRedeemAttempt('missing', '1', '1', { status: 'success' }), null);

        assert.deepEqual(Object.keys(storage.loadGiftCodes()), ['GIFT2026']);
    });

    test('corrupt files read as empty', () => {
        const storage = resetJsonStorage();
        storage.ensureDataDir();
        fs.writeFileSync(path.join(tmpDir, 'data', 'players.json'), '{not json');
        fs.writeFileSync(path.join(tmpDir, 'data', 'giftcodes.json'), '{not json');
        const originalError = console.error;
        console.error = () => {};
        try {
            assert.deepEqual(storage.loadPlayers(), {});
            assert.deepEqual(storage.loadGiftCodes(), {});
        } finally {
            console.error = originalError;
        }
    });
});
