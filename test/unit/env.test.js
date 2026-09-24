const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { loadEnv, EnvError } = require('../../src/config/env');

describe('loadEnv', () => {
    test('defaults when only the token is set', () => {
        const env = loadEnv({ DC_TOKEN: 'abc' });
        assert.deepEqual(env, {
            discordToken: 'abc',
            devGuildId: null,
            databasePath: './data/bearbot.db',
            opsWebhookUrl: null,
            schedulerTickSeconds: 30,
            logLevel: 'info',
            logFormat: 'text',
            autoRedeemEnabled: true,
            kingshot: {
                enabled: true,
                scanIntervalMinutes: 15,
                maxAccountsPerUser: 20,
                notificationChannelId: null
            }
        });
        assert.ok(Object.isFrozen(env));
    });

    test('missing or blank token fails', () => {
        for (const source of [{}, { DC_TOKEN: '' }, { DC_TOKEN: '   ' }]) {
            assert.throws(
                () => loadEnv(source),
                err => err instanceof EnvError && /DC_TOKEN/.test(err.message)
            );
        }
    });

    test('reads every optional setting', () => {
        const env = loadEnv({
            DC_TOKEN: 'abc',
            DEV_GUILD_ID: '123456789012345678',
            LOG_LEVEL: 'DEBUG',
            LOG_FORMAT: 'json',
            AUTO_REDEEM_ENABLED: 'false',
            KINGSHOT_ENABLED: 'no',
            KINGSHOT_SCAN_INTERVAL: '30',
            KINGSHOT_MAX_ACCOUNTS: '5'
        });
        assert.equal(env.devGuildId, '123456789012345678');
        assert.equal(env.logLevel, 'debug');
        assert.equal(env.logFormat, 'json');
        assert.equal(env.autoRedeemEnabled, false);
        assert.deepEqual(env.kingshot, {
            enabled: false,
            scanIntervalMinutes: 30,
            maxAccountsPerUser: 5,
            notificationChannelId: null
        });
    });

    test('accepts common boolean spellings', () => {
        for (const [raw, expected] of [
            ['1', true],
            ['TRUE', true],
            ['on', true],
            ['0', false],
            ['Off', false]
        ]) {
            assert.equal(loadEnv({ DC_TOKEN: 'x', KINGSHOT_ENABLED: raw }).kingshot.enabled, expected, raw);
        }
    });

    test('reports all invalid values at once', () => {
        try {
            loadEnv({
                DEV_GUILD_ID: 'my-server',
                LOG_LEVEL: 'loud',
                LOG_FORMAT: 'xml',
                AUTO_REDEEM_ENABLED: 'maybe',
                KINGSHOT_SCAN_INTERVAL: '0',
                KINGSHOT_MAX_ACCOUNTS: '2.5'
            });
            assert.fail('expected EnvError');
        } catch (err) {
            assert.ok(err instanceof EnvError);
            assert.equal(err.errors.length, 7);
            for (const name of [
                'DC_TOKEN',
                'DEV_GUILD_ID',
                'LOG_LEVEL',
                'LOG_FORMAT',
                'AUTO_REDEEM_ENABLED',
                'KINGSHOT_SCAN_INTERVAL',
                'KINGSHOT_MAX_ACCOUNTS'
            ]) {
                assert.match(err.message, new RegExp(name));
            }
        }
    });

    test('scan interval and account limit bounds', () => {
        // The scanner is a plain interval now, so anything up to a day is valid.
        // The old ceiling of 59 came from node-schedule's minute-range rule.
        assert.equal(loadEnv({ DC_TOKEN: 'x', KINGSHOT_SCAN_INTERVAL: '60' }).kingshot.scanIntervalMinutes, 60);
        assert.equal(loadEnv({ DC_TOKEN: 'x', KINGSHOT_SCAN_INTERVAL: '1440' }).kingshot.scanIntervalMinutes, 1440);
        assert.throws(() => loadEnv({ DC_TOKEN: 'x', KINGSHOT_SCAN_INTERVAL: '1441' }), EnvError);
        assert.throws(() => loadEnv({ DC_TOKEN: 'x', KINGSHOT_SCAN_INTERVAL: '0' }), EnvError);
        // 25 is Discord's select-menu cap, which /redeem uses to list accounts.
        assert.throws(() => loadEnv({ DC_TOKEN: 'x', KINGSHOT_MAX_ACCOUNTS: '26' }), EnvError);
    });
});
