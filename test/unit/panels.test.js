const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createPanelRegistry } = require('../../src/discord/panels');

describe('panel registry', () => {
    test('refresh edits the remembered panel message with the rendered config', async () => {
        const edits = [];
        const panels = createPanelRegistry({ render: config => ({ content: `events: ${config.events.length}` }) });
        panels.set('g1', { edit: async payload => edits.push(payload) });

        await panels.refresh('g1', { events: [1, 2] });
        assert.deepEqual(edits, [{ content: 'events: 2' }]);
    });

    test('refresh without a panel is a no-op', async () => {
        const panels = createPanelRegistry({
            render: () => {
                throw new Error('should not render');
            }
        });
        await assert.doesNotReject(panels.refresh('g1', { events: [] }));
    });

    test('a panel that can no longer be edited is forgotten', async () => {
        const panels = createPanelRegistry({ render: () => ({}) });
        panels.set('g1', { edit: async () => Promise.reject(new Error('Unknown Message')) });
        await panels.refresh('g1', { events: [] });
        assert.equal(panels.has('g1'), false);
    });

    test('set stores the message location so it survives a restart', async () => {
        const stored = [];
        const repo = { setPanel: async (...args) => stored.push(args), getPanel: async () => null };
        const panels = createPanelRegistry({ render: () => ({}), repo });

        panels.set('g1', { channelId: 'chan-1', id: 'msg-1', edit: async () => {} });
        await panels.refresh('g1', { events: [] });

        assert.deepEqual(stored, [['g1', 'chan-1', 'msg-1']]);
    });

    test('refresh after a restart re-fetches the stored panel message', async () => {
        const edits = [];
        const message = { edit: async payload => edits.push(payload) };
        const client = {
            channels: {
                fetch: async channelId => {
                    assert.equal(channelId, 'chan-1');
                    return { messages: { fetch: async id => (id === 'msg-1' ? message : null) } };
                }
            }
        };
        const panels = createPanelRegistry({
            render: config => ({ content: `events: ${config.events.length}` }),
            client,
            repo: { setPanel: async () => {}, getPanel: async () => ({ channelId: 'chan-1', messageId: 'msg-1' }) }
        });

        await panels.refresh('g1', { events: [1] });

        assert.deepEqual(edits, [{ content: 'events: 1' }]);
        assert.equal(panels.has('g1'), true, 'the re-fetched message is cached');
    });

    test('a stored panel whose message is gone is cleared', async () => {
        const cleared = [];
        const panels = createPanelRegistry({
            render: () => ({}),
            client: {
                channels: {
                    fetch: async () => {
                        throw new Error('Unknown Channel');
                    }
                }
            },
            repo: {
                setPanel: async (...args) => cleared.push(args),
                getPanel: async () => ({ channelId: 'chan-1', messageId: 'msg-1' })
            }
        });

        await panels.refresh('g1', { events: [] });

        assert.deepEqual(cleared, [['g1', null, null]]);
        assert.equal(panels.has('g1'), false);
    });
});
