const { afterEach, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { importJson, importJsonIfNeeded, IMPORT_MARKER } = require('../../src/storage/importJson');
const { createAccountsRepo } = require('../../src/storage/repos/accounts');
const { createGiftCodesRepo } = require('../../src/storage/repos/giftCodes');
const { createGuildsRepo } = require('../../src/storage/repos/guilds');
const { createMetaRepo } = require('../../src/storage/repos/meta');
const { openTestDb } = require('../helpers/testDb');

const PLAYERS = {
    'user-1': {
        accounts: [
            {
                id: 'acc-1',
                name: 'Main',
                playerId: '111',
                kingdom: '1',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-02T00:00:00.000Z'
            }
        ]
    },
    'user-2': {
        accounts: [{ id: 'acc-2', name: 'Theirs', playerId: '222', kingdom: '2' }]
    }
};

const GIFT_CODES = {
    GIFT2026: {
        code: 'GIFT2026',
        firstSeenAt: '2026-02-01T00:00:00.000Z',
        lastSeenAt: '2026-02-02T00:00:00.000Z',
        source: 'kingshot-website',
        sourceUrl: 'https://example.test',
        status: 'active',
        redeemResults: {
            '111_1': {
                playerId: '111',
                kingdom: '1',
                status: 'success',
                message: 'ok',
                timestamp: '2026-02-03T00:00:00.000Z'
            }
        }
    }
};

let dir;
let files;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bearbot-import-'));
    files = {
        config: path.join(dir, 'config.json'),
        players: path.join(dir, 'players.json'),
        giftCodes: path.join(dir, 'giftcodes.json')
    };
    fs.writeFileSync(files.config, JSON.stringify(require('../fixtures/legacy-config.json')));
    fs.writeFileSync(files.players, JSON.stringify(PLAYERS));
    fs.writeFileSync(files.giftCodes, JSON.stringify(GIFT_CODES));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('importJson', () => {
    test('imports guilds, events, accounts, codes and redeem attempts', async () => {
        const db = openTestDb();
        const fixture = require('../fixtures/legacy-config.json');

        const counts = await importJson(db, { files, logger: { warn() {}, info() {} } });

        assert.equal(counts.guilds, Object.keys(fixture).length);
        assert.equal(counts.accounts, 2);
        assert.equal(counts.giftCodes, 1);
        assert.equal(counts.redeemAttempts, 1);
        assert.deepEqual(counts.skipped, []);

        const guilds = createGuildsRepo(db);
        assert.deepEqual(await guilds.listGuildIds(), Object.keys(fixture).sort());
        const firstGuildId = Object.keys(fixture)[0];
        assert.deepEqual(
            (await guilds.load(firstGuildId)).events.map(e => e.name),
            fixture[firstGuildId].events.map(e => e.name)
        );

        const accounts = createAccountsRepo(db);
        const account = await accounts.findAccount('user-1', 'acc-1');
        assert.equal(account.playerId, '111');
        assert.equal(account.createdAt, '2026-01-01T00:00:00.000Z', 'original timestamps are kept');

        const code = await createGiftCodesRepo(db).get('GIFT2026');
        assert.equal(code.status, 'active');
        assert.equal(code.sourceUrl, 'https://example.test');
        assert.deepEqual(code.redeemResults['111_1'], {
            playerId: '111',
            kingdom: '1',
            status: 'success',
            message: 'ok',
            timestamp: '2026-02-03T00:00:00.000Z'
        });

        assert.ok(await createMetaRepo(db).get(IMPORT_MARKER));
    });

    test('the source files are left untouched', async () => {
        const db = openTestDb();
        const before = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f, 'utf8')]));
        await importJson(db, { files, logger: { warn() {}, info() {} } });
        for (const [key, file] of Object.entries(files)) {
            assert.equal(fs.readFileSync(file, 'utf8'), before[key]);
        }
    });

    test('--dry-run writes nothing', async () => {
        const db = openTestDb();
        await importJson(db, { files, logger: { warn() {}, info() {} }, dryRun: true });

        assert.deepEqual(await createGuildsRepo(db).listGuildIds(), []);
        assert.deepEqual(await createAccountsRepo(db).getUserAccounts('user-1'), []);
        assert.equal(await createMetaRepo(db).get(IMPORT_MARKER), null);
    });

    test('a duplicate Player ID is skipped, the rest still imports', async () => {
        const duplicate = {
            'user-1': { accounts: [{ id: 'acc-1', name: 'Main', playerId: '111', kingdom: '1' }] },
            'user-2': { accounts: [{ id: 'acc-9', name: 'Copy', playerId: '111', kingdom: '1' }] }
        };
        fs.writeFileSync(files.players, JSON.stringify(duplicate));

        const db = openTestDb();
        const counts = await importJson(db, { files, logger: { warn() {}, info() {} } });

        assert.equal(counts.accounts, 1);
        assert.equal(counts.skipped.length, 1);
        assert.match(counts.skipped[0], /111/);
        assert.equal((await createAccountsRepo(db).findAccountByPlayerId('111')).discordUserId, 'user-1');
    });

    test('missing files import as empty', async () => {
        const db = openTestDb();
        const counts = await importJson(db, {
            files: { config: path.join(dir, 'nope.json'), players: path.join(dir, 'nope2.json') },
            logger: { warn() {}, info() {} }
        });
        assert.deepEqual([counts.guilds, counts.accounts, counts.giftCodes], [0, 0, 0]);
    });
});

describe('importJsonIfNeeded', () => {
    const logger = { warn() {}, info() {} };

    test('runs once, then never again', async () => {
        const db = openTestDb();

        const first = await importJsonIfNeeded(db, { files, logger });
        assert.equal(first.accounts, 2);

        const second = await importJsonIfNeeded(db, { files, logger });
        assert.equal(second, null, 'the second run is a no-op');
        assert.equal((await createAccountsRepo(db).getUserAccounts('user-1')).length, 1, 'nothing was duplicated');
    });

    test('does nothing when there are no legacy files', async () => {
        const db = openTestDb();
        const result = await importJsonIfNeeded(db, {
            files: { config: path.join(dir, 'nope.json') },
            logger
        });
        assert.equal(result, null);
        assert.equal(await createMetaRepo(db).get(IMPORT_MARKER), null, 'no marker, so a later import can still run');
    });
});
