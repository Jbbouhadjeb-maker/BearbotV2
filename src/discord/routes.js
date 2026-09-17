const accounts = require('./handlers/accounts');
const configEvents = require('./handlers/config/events');
const configPanel = require('./handlers/config/panel');
const { createSettingsRoutes } = require('./handlers/config/settings');
const giftcodes = require('./handlers/giftcodes');
const { createTodayRoutes } = require('./handlers/today');

// Every interaction route the bot handles. Order only matters between overlapping matchers
// of the same kind; none overlap today.
function createRoutes({ clock } = {}) {
    return [
        ...createTodayRoutes({ clock }),
        ...accounts.routes,
        ...giftcodes.routes,
        ...configPanel.routes,
        ...configEvents.routes,
        ...createSettingsRoutes({ clock })
    ];
}

module.exports = { createRoutes };
