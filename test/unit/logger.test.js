const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createLogger } = require('../../src/lib/logger');

function recordingSink() {
    const lines = [];
    const push =
        method =>
        (...args) =>
            lines.push({ method, args });
    return { lines, log: push('log'), warn: push('warn'), error: push('error') };
}

const clock = () => new Date('2026-09-15T08:00:00.000Z');

describe('createLogger', () => {
    test('text format keeps the [timestamp] prefix and routes levels to console methods', () => {
        const sink = recordingSink();
        const logger = createLogger({ sink, clock });
        logger.info('hello', 42);
        logger.warn('careful');
        logger.error('boom');
        assert.deepEqual(sink.lines, [
            { method: 'log', args: ['[2026-09-15T08:00:00.000Z]', 'hello', 42] },
            { method: 'warn', args: ['[2026-09-15T08:00:00.000Z]', 'careful'] },
            { method: 'error', args: ['[2026-09-15T08:00:00.000Z]', 'boom'] }
        ]);
    });

    test('drops messages below the configured level', () => {
        const sink = recordingSink();
        const logger = createLogger({ level: 'warn', sink, clock });
        logger.debug('d');
        logger.info('i');
        logger.warn('w');
        logger.error('e');
        assert.deepEqual(
            sink.lines.map(l => l.args[1]),
            ['w', 'e']
        );
    });

    test('debug is hidden by default', () => {
        const sink = recordingSink();
        createLogger({ sink, clock }).debug('hidden');
        assert.equal(sink.lines.length, 0);
    });

    test('json format emits one parseable object per line', () => {
        const sink = recordingSink();
        createLogger({ format: 'json', sink, clock }).error('failed for guild', 'g1', { code: 7 });
        assert.equal(sink.lines.length, 1);
        assert.equal(sink.lines[0].method, 'error');
        assert.deepEqual(JSON.parse(sink.lines[0].args[0]), {
            ts: '2026-09-15T08:00:00.000Z',
            level: 'error',
            msg: 'failed for guild g1 { code: 7 }'
        });
    });
});
