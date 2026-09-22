const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createHarness } = require('../helpers/routeHarness');
const { createFakeGiftCodes, createFakeRedeemer } = require('../helpers/fakeContext');
const { onlyCall, toJSON } = require('../helpers/fakeInteraction');

const CODES = {
    GIFT2026: { code: 'GIFT2026', status: 'new', firstSeenAt: '2026-09-01T00:00:00Z' },
    VIP777: { code: 'VIP777', status: 'active', firstSeenAt: '2026-09-02T00:00:00Z' }
};

const content = i => onlyCall(i).payload.content;

describe('/giftcodes', () => {
    test('says when nothing has been found', async () => {
        const h = createHarness();
        const i = await h.send({ kind: 'command', name: 'giftcodes' });
        assert.equal(content(i), '🎁 No gift codes have been discovered yet.');
    });

    test('lists codes with status and total', async () => {
        const h = createHarness({ giftCodes: createFakeGiftCodes({ codes: CODES }) });
        const i = await h.send({ kind: 'command', name: 'giftcodes' });
        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        assert.deepEqual(
            embed.fields.map(f => f.name),
            ['GIFT2026', 'VIP777']
        );
        assert.match(embed.fields[0].value, /^Status: `new`\nFound: /);
        assert.equal(embed.footer.text, 'Total: 2 code(s)');
    });

    test('shows at most 25 codes', async () => {
        const codes = Object.fromEntries(
            Array.from({ length: 30 }, (_, n) => [
                `CODE${n}`,
                { code: `CODE${n}`, status: 'new', firstSeenAt: '2026-09-01' }
            ])
        );
        const h = createHarness({ giftCodes: createFakeGiftCodes({ codes }) });
        const embed = toJSON(onlyCall(await h.send({ kind: 'command', name: 'giftcodes' })).payload.embeds[0]);
        assert.equal(embed.fields.length, 25);
        assert.equal(embed.footer.text, 'Total: 30 code(s)');
    });
});

describe('/giftcode-status', () => {
    test('shows scanner stats to admins', async () => {
        const h = createHarness({
            giftCodes: createFakeGiftCodes({
                codes: CODES,
                stats: { scanCount: 4, totalCodesFound: 2, newCodes: 1, activeCodes: 1, lastError: 'Source X: timeout' }
            })
        });
        const i = await h.send({ kind: 'command', name: 'giftcode-status', admin: true });
        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        assert.deepEqual(
            embed.fields.map(f => [f.name, f.value]),
            [
                ['Last Scan', 'Never'],
                ['Scan Count', '4'],
                ['Codes Found', '2'],
                ['Total Unique Codes', '2'],
                ['New Codes', '1'],
                ['Active Codes', '1']
            ]
        );
        assert.equal(embed.footer.text, 'Source X: timeout');
    });
});

describe('/redeem', () => {
    async function harness() {
        const h = createHarness({ giftCodes: createFakeGiftCodes({ codes: CODES }) });
        const main = await h.ctx.accounts.addAccount('user-1', '111', '1', 'Main');
        const farm = await h.ctx.accounts.addAccount('user-1', '222', '2', 'Farm');
        return { ...h, main, farm };
    }

    test('requires a registered account', async () => {
        const h = createHarness({ giftCodes: createFakeGiftCodes({ codes: CODES }) });
        const i = await h.send({ kind: 'command', name: 'redeem', options: { code: 'GIFT2026' } });
        assert.equal(content(i), '❌ You have no registered Kingshot accounts. Use `/register` first!');
    });

    test('validates the code', async () => {
        const h = await harness();
        const i = await h.send({ kind: 'command', name: 'redeem', options: { code: 'no-dashes!' } });
        assert.equal(content(i), '❌ Gift code must contain only letters and numbers.');
    });

    test('requires the code to be known', async () => {
        const h = await harness();
        const i = await h.send({ kind: 'command', name: 'redeem', options: { code: 'UNKNOWN1' } });
        assert.equal(content(i), "❌ This code doesn't exist in our database yet.");
    });

    test('offers a multi-select of my accounts (code normalised)', async () => {
        const h = await harness();
        const i = await h.send({ kind: 'command', name: 'redeem', options: { code: ' gift2026 ' } });
        const { payload } = onlyCall(i);
        assert.equal(payload.content, '🎁 Select which accounts to redeem **`GIFT2026`** on:');
        const select = toJSON(payload.components)[0].components[0];
        assert.equal(select.custom_id, 'kingshot_redeem_select:GIFT2026');
        assert.equal(select.min_values, 1);
        assert.equal(select.max_values, 2);
        assert.deepEqual(
            select.options.map(o => [o.label, o.value, o.description]),
            [
                ['Main', h.main.id, 'ID: 111 | Kingdom: 1'],
                ['Farm', h.farm.id, 'ID: 222 | Kingdom: 2']
            ]
        );
    });

    test('redeems on the selected accounts and reports each result', async () => {
        const h = await harness();
        h.ctx.redeemer = createFakeRedeemer(({ playerId }) =>
            playerId === '111'
                ? { status: 'success', message: 'Redeemed!' }
                : { status: 'already_redeemed', message: 'Already used' }
        );
        const i = await h.send({
            kind: 'stringSelect',
            customId: 'kingshot_redeem_select:GIFT2026',
            values: [h.main.id, h.farm.id]
        });

        assert.deepEqual(h.ctx.redeemer.calls, [
            { code: 'GIFT2026', playerId: '111', kingdom: '1' },
            { code: 'GIFT2026', playerId: '222', kingdom: '2' }
        ]);
        const embed = toJSON(onlyCall(i).payload.embeds[0]);
        assert.equal(embed.title, '🎁 Redeem Results for `GIFT2026`');
        assert.deepEqual(
            embed.fields.map(f => [f.name, f.value]),
            [
                ['✅ Main', 'Redeemed!'],
                ['⚠️ Farm', 'Already used']
            ]
        );
    });

    // KNOWN BUG (plan Phase 5 / PRD #5): engine statuses are missing from the emoji map.
    test('engine statuses like "failed" currently render as ❓ (known bug)', async () => {
        const h = await harness();
        h.ctx.redeemer = createFakeRedeemer(() => ({ status: 'failed', message: '' }));
        const i = await h.send({
            kind: 'stringSelect',
            customId: 'kingshot_redeem_select:GIFT2026',
            values: [h.main.id]
        });
        const [field] = toJSON(onlyCall(i).payload.embeds[0]).fields;
        assert.deepEqual([field.name, field.value], ['❓ Main', 'No message']);
    });

    test("ignores accounts that aren't mine", async () => {
        const h = await harness();
        const theirs = await h.ctx.accounts.addAccount('other-user', '999', '9', 'Theirs');
        const i = await h.send({
            kind: 'stringSelect',
            customId: 'kingshot_redeem_select:GIFT2026',
            values: [theirs.id]
        });
        assert.equal(content(i), '❌ No valid accounts selected.');
        assert.equal(h.ctx.redeemer.calls.length, 0);
    });
});
