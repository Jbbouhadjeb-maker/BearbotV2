const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createOps, silentOps } = require('../../src/lib/ops');

// Captures what would have been POSTed to the webhook.
function fakeFetch({ fail = false } = {}) {
    const posts = [];
    const impl = async (url, init) => {
        posts.push({ url, body: JSON.parse(init.body) });
        if (fail) throw new Error('webhook down');
        return { ok: true };
    };
    impl.posts = posts;
    return impl;
}

const contents = fetchImpl => fetchImpl.posts.map(p => p.body.content);
const settle = () => new Promise(resolve => setTimeout(resolve, 15));

describe('ops alerter', () => {
    test('does nothing at all when no webhook is configured', async () => {
        const fetchImpl = fakeFetch();
        const ops = createOps({ webhookUrl: null, fetchImpl, flushMs: 1 });

        assert.equal(ops.enabled, false);
        ops.error('something broke');
        await ops.flush();

        assert.equal(fetchImpl.posts.length, 0);
    });

    test('posts a buffered alert to the webhook', async () => {
        const fetchImpl = fakeFetch();
        const ops = createOps({ webhookUrl: 'https://hook', fetchImpl, flushMs: 1 });

        ops.error('Redemption failed');
        await settle();

        assert.equal(fetchImpl.posts.length, 1);
        assert.equal(fetchImpl.posts[0].url, 'https://hook');
        assert.match(contents(fetchImpl)[0], /🚨 Redemption failed/);
    });

    // The point of buffering: a crash loop must not become 200 messages.
    test('collapses identical alerts into a count', async () => {
        const fetchImpl = fakeFetch();
        const ops = createOps({ webhookUrl: 'https://hook', fetchImpl, flushMs: 5 });

        for (let i = 0; i < 37; i++) ops.error('Same failure');
        await settle();

        assert.equal(fetchImpl.posts.length, 1, 'one post, not 37');
        assert.match(contents(fetchImpl)[0], /×37/);
    });

    test('caps how many distinct alerts one post carries', async () => {
        const fetchImpl = fakeFetch();
        const ops = createOps({ webhookUrl: 'https://hook', fetchImpl, flushMs: 5, maxPerFlush: 2 });

        ops.warn('one');
        ops.warn('two');
        ops.warn('three');
        ops.warn('four');
        await settle();

        const body = contents(fetchImpl)[0];
        assert.match(body, /one/);
        assert.match(body, /two/);
        assert.match(body, /2 more kind\(s\) of alert suppressed/);
    });

    // A broken webhook must not generate alerts about the broken webhook.
    test('a failing webhook is swallowed, never re-reported', async () => {
        const fetchImpl = fakeFetch({ fail: true });
        const warnings = [];
        const ops = createOps({
            webhookUrl: 'https://hook',
            fetchImpl,
            flushMs: 1,
            logger: { warn: msg => warnings.push(msg) }
        });

        ops.error('first');
        await settle();

        assert.equal(fetchImpl.posts.length, 1, 'it tried once');
        assert.equal(warnings.length, 1, 'and only logged locally');
        assert.match(warnings[0], /ops webhook failed/);
    });

    // A deleted webhook answers 404 without throwing, so the failure is
    // invisible unless the status is read. This is how you find out.
    test('a rejected alert is logged locally, not silently dropped', async () => {
        const warnings = [];
        const ops = createOps({
            webhookUrl: 'https://hook',
            fetchImpl: async () => ({ ok: false, status: 404 }),
            flushMs: 1,
            logger: { warn: msg => warnings.push(msg) }
        });

        ops.error('first');
        await settle();

        assert.equal(warnings.length, 1, 'logged once');
        assert.match(warnings[0], /rejected the alert: HTTP 404/);
    });

    test('flush posts immediately instead of waiting for the window', async () => {
        const fetchImpl = fakeFetch();
        const ops = createOps({ webhookUrl: 'https://hook', fetchImpl, flushMs: 60_000 });

        ops.info('Shutting down');
        assert.equal(fetchImpl.posts.length, 0, 'still buffered');

        await ops.flush();
        assert.equal(fetchImpl.posts.length, 1, 'sent without waiting a minute');
    });

    test('levels are marked distinctly', async () => {
        const fetchImpl = fakeFetch();
        const ops = createOps({ webhookUrl: 'https://hook', fetchImpl, flushMs: 5 });

        ops.info('started');
        ops.warn('missed one');
        ops.error('crashed');
        await settle();

        const body = contents(fetchImpl)[0];
        assert.match(body, /ℹ️ started/);
        assert.match(body, /⚠️ missed one/);
        assert.match(body, /🚨 crashed/);
    });

    test('silentOps satisfies the same shape', async () => {
        assert.equal(silentOps.enabled, false);
        silentOps.info('x');
        silentOps.warn('x');
        silentOps.error('x');
        await assert.doesNotReject(() => silentOps.flush());
    });
});
