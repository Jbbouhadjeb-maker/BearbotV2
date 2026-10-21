// Small key/value table for bookkeeping: the import marker and command hashes.
function createMetaRepo(db) {
    const select = db.prepare('SELECT value FROM meta WHERE key = ?');
    const upsert = db.prepare(`
        INSERT INTO meta (key, value) VALUES (?, ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `);
    const del = db.prepare('DELETE FROM meta WHERE key = ?');

    return {
        async get(key) {
            return select.get(key)?.value ?? null;
        },
        async set(key, value) {
            upsert.run(key, value);
        },
        // Used when the thing a key records has ceased to exist — a guild's command
        // registration that has been cleared, say. Storing NULL would read the same
        // through get(), but leaves a row claiming a registration we deliberately undid.
        async remove(key) {
            del.run(key);
        }
    };
}

module.exports = { createMetaRepo };
