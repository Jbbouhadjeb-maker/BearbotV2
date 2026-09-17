const { createRouter } = require('../../src/discord/router');
const { createRoutes } = require('../../src/discord/routes');
const { silentLogger } = require('../../src/lib/logger');
const { createTestContext } = require('./fakeContext');
const { fakeInteraction } = require('./fakeInteraction');

const FIXED_NOW = new Date('2026-09-15T08:00:00.000Z');

// Routes interactions through the real router + routes against an in-memory context.
function createHarness({ now = FIXED_NOW, ...contextOptions } = {}) {
    const ctx = createTestContext(contextOptions);
    const route = createRouter(createRoutes({ clock: () => now }), { logger: silentLogger });

    async function send(interactionOptions) {
        const interaction = fakeInteraction(interactionOptions);
        await route(interaction, ctx);
        return interaction;
    }

    return { ctx, route, send };
}

module.exports = { createHarness, FIXED_NOW };
