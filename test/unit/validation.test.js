const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const {
    validatePlayerId,
    validateKingdom,
    validateAccountName,
    validateGiftCode,
    extractGiftCodesFromText
} = require('../../src/domain/validation');

describe('validatePlayerId', () => {
    test('accepts and trims digits', () => {
        assert.deepEqual(validatePlayerId(' 123456789 '), { valid: true, value: '123456789' });
    });

    test('rejects non-strings, empty, non-digits and over-long IDs', () => {
        for (const input of [123, null, '', '   ', '12a45', '-123', '1'.repeat(21)]) {
            assert.equal(validatePlayerId(input).valid, false, `input=${input}`);
        }
    });

    test('accepts the 20-digit maximum', () => {
        assert.equal(validatePlayerId('1'.repeat(20)).valid, true);
    });
});

describe('validateKingdom', () => {
    test('accepts strings and numbers, normalised to string', () => {
        assert.deepEqual(validateKingdom(' 1234 '), { valid: true, value: '1234' });
        assert.deepEqual(validateKingdom(1), { valid: true, value: '1' });
        assert.deepEqual(validateKingdom(9999), { valid: true, value: '9999' });
    });

    test('rejects out of range, non-integers and garbage', () => {
        for (const input of ['0', '10000', '12.5', 'abc', null, {}]) {
            assert.equal(validateKingdom(input).valid, false, `input=${input}`);
        }
    });

    // Documents current behaviour: Number('') === 0 → rejected by range, not by emptiness.
    test('empty string is rejected', () => {
        assert.equal(validateKingdom('').valid, false);
    });
});

describe('validateAccountName', () => {
    test('optional: empty values become null', () => {
        for (const input of [null, undefined, '', '   ']) {
            assert.deepEqual(validateAccountName(input), { valid: true, value: null });
        }
    });

    test('trims and enforces 50 chars', () => {
        assert.deepEqual(validateAccountName('  Main  '), { valid: true, value: 'Main' });
        assert.equal(validateAccountName('x'.repeat(50)).valid, true);
        assert.equal(validateAccountName('x'.repeat(51)).valid, false);
    });
});

describe('validateGiftCode', () => {
    test('uppercases and trims', () => {
        assert.deepEqual(validateGiftCode(' ks2026gift '), { valid: true, value: 'KS2026GIFT' });
    });

    test('length 3–20 and alphanumeric only', () => {
        assert.equal(validateGiftCode('AB').valid, false);
        assert.equal(validateGiftCode('ABC').valid, true);
        assert.equal(validateGiftCode('A'.repeat(20)).valid, true);
        assert.equal(validateGiftCode('A'.repeat(21)).valid, false);
        assert.equal(validateGiftCode('KS-2026').valid, false);
        assert.equal(validateGiftCode(42).valid, false);
    });
});

describe('extractGiftCodesFromText', () => {
    test('finds mixed letter+digit tokens, uppercased and de-duplicated', () => {
        const text = 'New codes: ks2026gift and KS2026GIFT, also VIP777bonus! Visit kingshot today.';
        assert.deepEqual(extractGiftCodesFromText(text), ['KS2026GIFT', 'VIP777BONUS']);
    });

    test('ignores pure words, pure numbers and short tokens', () => {
        assert.deepEqual(extractGiftCodesFromText('WELCOME 123456789 AB12 information'), []);
    });

    test('non-string input yields []', () => {
        assert.deepEqual(extractGiftCodesFromText(null), []);
        assert.deepEqual(extractGiftCodesFromText(undefined), []);
    });
});
