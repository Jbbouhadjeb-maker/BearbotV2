const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildCustomId, parseCustomId } = require('../../src/discord/customId');

describe('customId', () => {
    test('round-trips parts', () => {
        const id = buildCustomId('evt', '1e23c145-89b5-440f-919a-e7853f794c07', 'toggle');
        assert.equal(id, 'evt:1e23c145-89b5-440f-919a-e7853f794c07:toggle');
        assert.deepEqual(parseCustomId(id), ['evt', '1e23c145-89b5-440f-919a-e7853f794c07', 'toggle']);
    });

    test('ids without separators parse to a single part', () => {
        assert.deepEqual(parseCustomId('evt_add'), ['evt_add']);
    });

    test('rejects parts containing the separator', () => {
        assert.throws(() => buildCustomId('evt', 'a:b', 'toggle'), /must not contain/);
    });

    test('rejects ids longer than Discord allows (100)', () => {
        assert.equal(buildCustomId('x'.repeat(100)).length, 100);
        assert.throws(() => buildCustomId('x'.repeat(101)), /exceeds 100/);
    });
});
