const { randomUUID } = require('crypto');

function newEvent(props = {}) {
    return {
        id: randomUUID(),
        name: 'New Event',
        emoji: '📌',
        type: 'daily',
        time: '12:00',
        lead: 10,
        intervalHours: 48,
        days: [],
        date: null,
        message: null, // optional custom text; falls back to the default reminder when blank
        enabled: true,
        ...props
    };
}

function findEvent(config, id) {
    return (config.events || []).find(e => e.id === id);
}

module.exports = { newEvent, findEvent };
