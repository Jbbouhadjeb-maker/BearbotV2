const { afterEach, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { closeDb, migrate, openDb } = require('../../src/storage/db');

let dir;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bearbot-db-'));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const tableNames = db =>
    db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map(row => row.name);

describe('openDb', () => {
    test('creates the schema and records the migration', () => {
        const db = openDb(':memory:');
        assert.deepEqual(tableNames(db), [
            'accounts',
            'events',
            'gift_codes',
            'guilds',
            'meta',
            'redeem_attempts',
            'reminder_fires',
            'schema_migrations'
        ]);
        assert.deepEqual(
            db
                .prepare('SELECT version FROM schema_migrations')
                .all()
                .map(r => r.version),
            ['001_init', '002_guild_name', '003_reminder_fires', '004_utc_only', '005_cycle_and_anchors']
        );

        const guildColumns = db
            .prepare('PRAGMA table_info(guilds)')
            .all()
            .map(c => c.name);
        assert.ok(guildColumns.includes('name'), 'migration 002 adds guilds.name');
        assert.ok(guildColumns.includes('name_updated_at'));
    });

    test('a database created before migration 002 upgrades in place', () => {
        const file = path.join(dir, 'old.db');

        // Build a database that only knows about 001, as an older install would have.
        const legacy = new (require('better-sqlite3'))(file);
        legacy.exec(fs.readFileSync(path.join(__dirname, '../../src/storage/migrations/001_init.sql'), 'utf8'));
        legacy.exec(
            'CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);' +
                "INSERT INTO schema_migrations VALUES ('001_init', '2026-01-01T00:00:00.000Z');"
        );
        const now = new Date().toISOString();
        legacy
            .prepare('INSERT INTO guilds (guild_id, channel_id, created_at, updated_at) VALUES (?, ?, ?, ?)')
            .run('g1', 'c1', now, now);
        legacy.close();

        const upgraded = openDb(file);
        assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM guilds').get().n, 1, 'existing rows survive');
        assert.equal(upgraded.prepare('SELECT channel_id FROM guilds WHERE guild_id = ?').get('g1').channel_id, 'c1');
        assert.equal(upgraded.prepare('SELECT name FROM guilds WHERE guild_id = ?').get('g1').name, null);
        assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 5);
        closeDb(upgraded);
    });

    test('migrations are idempotent and data survives a reopen', () => {
        const file = path.join(dir, 'nested', 'bearbot.db');

        const first = openDb(file);
        first.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('k', 'v');
        closeDb(first);

        const second = openDb(file);
        assert.equal(second.prepare('SELECT value FROM meta WHERE key = ?').get('k').value, 'v');
        const applied = second.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;

        // Running the migrations again changes nothing.
        migrate(second);
        assert.equal(second.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, applied);
        closeDb(second);
    });

    test('enforces foreign keys, so events cannot outlive their guild', () => {
        const db = openDb(':memory:');
        assert.equal(db.pragma('foreign_keys', { simple: true }), 1);

        const now = new Date().toISOString();
        db.prepare('INSERT INTO guilds (guild_id, created_at, updated_at) VALUES (?, ?, ?)').run('g1', now, now);
        db.prepare(
            "INSERT INTO events (id, guild_id, name, type, time, position) VALUES ('e1', 'g1', 'Bear', 'daily', '12:00', 0)"
        ).run();

        db.prepare('DELETE FROM guilds WHERE guild_id = ?').run('g1');
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0, 'events cascade with the guild');
    });

    // Pins the CHECK on events.type in both directions. SQLite cannot alter a
    // CHECK without rebuilding the table, so narrowing this list by accident
    // would be expensive to undo — 'cycle' is reserved for the rotation weeks.
    test('accepts every supported event type and rejects unknown ones', () => {
        const db = openDb(':memory:');
        const now = new Date().toISOString();
        db.prepare('INSERT INTO guilds (guild_id, created_at, updated_at) VALUES (?, ?, ?)').run('g1', now, now);
        const insert = db.prepare(
            'INSERT INTO events (id, guild_id, name, type, time, position) VALUES (?, ?, ?, ?, ?, ?)'
        );

        const types = ['daily', 'weekly', 'interval', 'cycle', 'once'];
        types.forEach((type, i) => insert.run(`e${i}`, 'g1', type, type, '12:00', i));
        assert.deepEqual(
            db
                .prepare('SELECT type FROM events ORDER BY position')
                .all()
                .map(r => r.type),
            types
        );

        assert.throws(() => insert.run('bad', 'g1', 'X', 'fortnightly', '12:00', 9), /CHECK constraint failed/);
    });

    test('closeDb is safe to call twice', () => {
        const db = openDb(':memory:');
        closeDb(db);
        assert.doesNotThrow(() => closeDb(db));
    });
});
