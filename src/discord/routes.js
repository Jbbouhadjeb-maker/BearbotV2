const accounts = require('./handlers/accounts');
const configEvents = require('./handlers/config/events');
const { createPanelRoutes } = require('./handlers/config/panel');
const configPrompts = require('./handlers/config/prompts');
const { createResetRoutes } = require('./handlers/config/reset');
const { createSetupRoutes } = require('./handlers/config/setup');
const { createSettingsRoutes } = require('./handlers/config/settings');
const giftcodes = require('./handlers/giftcodes');
const { createHelpRoutes } = require('./handlers/help');
const { createTodayRoutes } = require('./handlers/today');

// Every interaction route the bot handles. Order only matters between overlapping matchers
// of the same kind; none overlap today.
function createRoutes({ clock } = {}) {
    const routes = [
        ...createTodayRoutes({ clock }),
        ...accounts.routes,
        ...giftcodes.routes,
        ...createPanelRoutes({ clock }),
        ...configEvents.routes,
        ...configPrompts.routes,
        ...createSettingsRoutes({ clock }),
        ...createSetupRoutes({ clock }),
        ...createResetRoutes({ clock })
    ];

    // Built last and given the table itself: /help reads each command's declared
    // permission from here rather than keeping its own copy. Passing the array
    // (instead of help importing this module) keeps the requires acyclic.
    routes.push(...createHelpRoutes({ routes }));
    return routes;
}

module.exports = { createRoutes };
