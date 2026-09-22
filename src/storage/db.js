const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function readMigrations() {
    return fs
        .readdirSync(MIGRATIONS_DIR)
        .filter(file => file.endsWith('.sql'))
        .sort()
        .map(file => ({
            version: file.replace(/\.sql$/, ''),
            sql: fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
        }));
}

// Applies every migration the database hasn't seen yet, each in its own transaction.
// Idempotent: re-opening the same file is a no-op.
function migrate(db, { logger } = {}) {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(
        db
            .prepare('SELECT version FROM schema_migrations')
            .all()
            .map(row => row.version)
    );
    const record = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');

    for (const { version, sql } of readMigrations()) {
        if (applied.has(version)) continue;
        db.transaction(() => {
            db.exec(sql);
            record.run(version, new Date().toISOString());
        })();
        logger?.info(`🗃️  Applied migration ${version}`);
    }
    return db;
}

// Opens the database (creating its directory when needed) and brings the schema up to date.
function openDb(file = './data/bearbot.db', { logger } = {}) {
    if (file !== ':memory:') {
        fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    }
    const db = new Database(file);
    // WAL keeps reads working during writes; it isn't available for in-memory databases.
    if (file !== ':memory:') db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    return migrate(db, { logger });
}

function closeDb(db) {
    try {
        db?.close();
    } catch {
        // already closed
    }
}

module.exports = { openDb, closeDb, migrate };
