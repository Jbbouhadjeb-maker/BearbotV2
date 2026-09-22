// Small key/value table for bookkeeping: the import marker and command hashes.
function createMetaRepo(db) {
    const select = db.prepare('SELECT value FROM meta WHERE key = ?');
    const upsert = db.prepare(`
        INSERT INTO meta (key, value) VALUES (?, ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `);

    return {
        async get(key) {
            return select.get(key)?.value ?? null;
        },
        async set(key, value) {
            upsert.run(key, value);
        }
    };
}

module.exports = { createMetaRepo };
