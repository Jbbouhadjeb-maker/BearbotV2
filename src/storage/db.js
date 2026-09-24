const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

// Migrations are `NNN_name.sql`, or `NNN_name.js` for changes SQL cannot express
// — converting timezones, say, which needs real date arithmetic. A .js migration
// exports `up(db)` and runs inside the same transaction as everything else.
function readMigrations() {
    return fs
        .readdirSync(MIGRATIONS_DIR)
        .filter(file => file.endsWith('.sql') || file.endsWith('.js'))
        .sort()
        .map(file => {
            const full = path.join(MIGRATIONS_DIR, file);
            if (file.endsWith('.js')) {
                return { version: file.replace(/\.js$/, ''), run: db => require(full).up(db) };
            }
            const sql = fs.readFileSync(full, 'utf8');
            return { version: file.replace(/\.sql$/, ''), run: db => db.exec(sql) };
        });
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

    for (const { version, run } of readMigrations()) {
        if (applied.has(version)) continue;
        db.transaction(() => {
            run(db);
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
