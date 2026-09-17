const { afterEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { silentLogger } = require('../../src/lib/logger');
const { createGiftCodeScanner } = require('../../src/scheduler/giftCodeScanner');

const SETTINGS = { enabled: true, scanIntervalMinutes: 15, notificationChannelId: null };

function fakeManager(results = []) {
    const calls = [];
    return {
        calls,
        async scanSources(sources) {
            calls.push(sources);
            const next = results.shift();
            if (next instanceof Error) throw next;
            return next ?? [];
        }
    };
}

function fakeClient({ textBased = true, fail = false } = {}) {
    const sent = [];
    return {
        sent,
        channels: {
            async fetch(id) {
                if (fail) throw new Error('Unknown Channel');
                return { id, isTextBased: () => textBased, send: async payload => sent.push({ id, payload }) };
            }
        }
    };
}

function recordingLogger() {
    const lines = [];
    const push =
        level =>
        (...args) =>
            lines.push({ level, msg: args.join(' ') });
    return { lines, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') };
}

let scanner;
afterEach(() => scanner?.stop());

describe('giftCodeScanner', () => {
    test('disabled scanner does nothing', async () => {
        const manager = fakeManager();
        scanner = createGiftCodeScanner({
            client: fakeClient(),
            manager,
            sources: [],
            settings: { ...SETTINGS, enabled: false },
            logger: silentLogger
        });
        await scanner.start();
        assert.equal(scanner.isRunning(), false);
        assert.equal(manager.calls.length, 0);
    });

    test('start runs an initial scan with the configured sources and schedules repeats', async () => {
        const sources = [{ name: 'a' }, { name: 'b' }];
        const manager = fakeManager([[{ code: 'NEW1', source: 'a' }]]);
        const client = fakeClient();
        scanner = createGiftCodeScanner({ client, manager, sources, settings: SETTINGS, logger: silentLogger });

        await scanner.start();
        assert.equal(scanner.isRunning(), true);
        assert.deepEqual(manager.calls, [sources]);
        assert.equal(client.sent.length, 0, 'initial scan does not notify');

        scanner.stop();
        assert.equal(scanner.isRunning(), false);
    });

    test('starting twice warns and keeps a single job', async () => {
        const logger = recordingLogger();
        scanner = createGiftCodeScanner({
            client: fakeClient(),
            manager: fakeManager(),
            sources: [],
            settings: SETTINGS,
            logger
        });
        await scanner.start();
        await scanner.start();
        assert.ok(logger.lines.some(l => l.level === 'warn' && /already running/.test(l.msg)));
    });

    test('an initial scan failure is logged, not thrown', async () => {
        const logger = recordingLogger();
        scanner = createGiftCodeScanner({
            client: fakeClient(),
            manager: fakeManager([new Error('offline')]),
            sources: [],
            settings: SETTINGS,
            logger
        });
        await assert.doesNotReject(scanner.start());
        assert.ok(logger.lines.some(l => l.level === 'warn' && /offline/.test(l.msg)));
    });

    test('scanOnce notifies the channel once per new code', async () => {
        const client = fakeClient();
        scanner = createGiftCodeScanner({
            client,
            manager: fakeManager([
                [
                    { code: 'NEW1', source: 'kingshot-website' },
                    { code: 'NEW2', source: 'discord' }
                ]
            ]),
            sources: [],
            settings: { ...SETTINGS, notificationChannelId: 'codes-channel' },
            logger: silentLogger
        });

        const found = await scanner.scanOnce();
        assert.equal(found.length, 2);
        assert.deepEqual(
            client.sent.map(s => [s.id, s.payload.embeds[0].data.fields[0].value]),
            [
                ['codes-channel', '`NEW1`'],
                ['codes-channel', '`NEW2`']
            ]
        );
    });

    test('no notification channel, no new codes, or non-text channel → nothing sent', async () => {
        for (const { settings, results, client } of [
            { settings: SETTINGS, results: [[{ code: 'A', source: 's' }]], client: fakeClient() },
            { settings: { ...SETTINGS, notificationChannelId: 'c' }, results: [[]], client: fakeClient() },
            {
                settings: { ...SETTINGS, notificationChannelId: 'c' },
                results: [[{ code: 'A', source: 's' }]],
                client: fakeClient({ textBased: false })
            }
        ]) {
            const s = createGiftCodeScanner({
                client,
                manager: fakeManager(results),
                sources: [],
                settings,
                logger: silentLogger
            });
            await s.scanOnce();
            assert.equal(client.sent.length, 0);
        }
    });

    test('a notification failure is logged, not thrown', async () => {
        const logger = recordingLogger();
        scanner = createGiftCodeScanner({
            client: fakeClient({ fail: true }),
            manager: fakeManager([[{ code: 'A', source: 's' }]]),
            sources: [],
            settings: { ...SETTINGS, notificationChannelId: 'c' },
            logger
        });
        await assert.doesNotReject(scanner.scanOnce());
        assert.ok(logger.lines.some(l => l.level === 'warn' && /Unknown Channel/.test(l.msg)));
    });
});
