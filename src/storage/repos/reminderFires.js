// Record of reminders already handled, keyed by (event, scheduled instant).
// The scheduler writes here BEFORE sending, so a crash mid-batch cannot produce
// a duplicate on the next tick.
function createReminderFiresRepo(db) {
    const insert = db.prepare(`
        INSERT INTO reminder_fires (event_id, fire_at, status, recorded_at)
        VALUES (@eventId, @fireAt, @status, @now)
        ON CONFLICT (event_id, fire_at) DO NOTHING
    `);
    const selectOne = db.prepare('SELECT status FROM reminder_fires WHERE event_id = ? AND fire_at = ?');
    const deleteOlder = db.prepare('DELETE FROM reminder_fires WHERE fire_at < ?');
    const countAll = db.prepare('SELECT COUNT(*) AS n FROM reminder_fires');

    const key = fireAt => (fireAt instanceof Date ? fireAt.toISOString() : String(fireAt));

    // Claims this (event, instant) pair. Returns false when it was already taken,
    // which is how the caller knows to skip rather than send twice.
    async function claim(eventId, fireAt, status = 'sent') {
        const changes = insert.run({ eventId, fireAt: key(fireAt), status, now: new Date().toISOString() }).changes;
        return changes > 0;
    }

    async function statusOf(eventId, fireAt) {
        return selectOne.get(eventId, key(fireAt))?.status ?? null;
    }

    // Keeps the table from growing forever. Anything older than the window can
    // never be re-sent anyway, because the scheduler only looks back hours.
    async function prune(before) {
        return deleteOlder.run(key(before)).changes;
    }

    async function count() {
        return countAll.get().n;
    }

    return { claim, statusOf, prune, count };
}

module.exports = { createReminderFiresRepo };
