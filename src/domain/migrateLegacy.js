const { newEvent } = require('./events');

// Convert an old-shape config (bear1/bear2/arena) into the unified events list.
// Idempotent: skips configs that already have an events array.
function migrateGuildConfig(cfg) {
    if (Array.isArray(cfg.events)) return cfg;

    const events = [];
    if (cfg.bear1)
        events.push(
            newEvent({
                name: 'Bear Trap 1',
                emoji: '🐻',
                type: 'interval',
                time: cfg.bear1,
                intervalHours: 48,
                lead: 10
            })
        );
    if (cfg.bear2)
        events.push(
            newEvent({
                name: 'Bear Trap 2',
                emoji: '🐻',
                type: 'interval',
                time: cfg.bear2,
                intervalHours: 48,
                lead: 10
            })
        );
    if (cfg.arena) events.push(newEvent({ name: 'Arena', emoji: '⚔️', type: 'daily', time: '23:50', lead: 0 }));

    cfg.events = events;
    delete cfg.bear1;
    delete cfg.bear2;
    delete cfg.arena;
    return cfg;
}

module.exports = { migrateGuildConfig };
