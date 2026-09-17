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
});
