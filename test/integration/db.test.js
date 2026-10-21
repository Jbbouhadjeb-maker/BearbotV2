const { afterEach, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { closeDb, migrate, openDb } = require('../../src/storage/db');

const MIGRATION_COUNT = fs
    .readdirSync(path.join(__dirname, '..', '..', 'src', 'storage', 'migrations'))
    .filter(f => f.endsWith('.sql') || f.endsWith('.js')).length;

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
            [
                '001_init',
                '002_guild_name',
                '003_reminder_fires',
                '004_utc_only',
                '005_cycle_and_anchors',
                '006_event_presets',
                '007_digest_and_leads',
                '008_prompts',
                '009_time_offset',
                '010_fire_status',
                '011_expected_count'
            ]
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
        // Counted from the directory rather than hardcoded: the claim is "every
        // migration ran", which should not need editing each time one is added.
        assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, MIGRATION_COUNT);
        closeDb(upgraded);
    });

    // 010 rebuilds reminder_fires to widen its CHECK, because SQLite cannot alter
    // one in place. A rebuild is the migration most able to lose data, so it is
    // worth proving against rows written by the old schema.
    test('migration 010 rebuilds reminder_fires without losing anything', () => {
        const file = path.join(dir, 'fires.db');
        const migrations = path.join(__dirname, '../../src/storage/migrations');

        // A database that knows 001-009, as an install from before this did.
        const legacy = new (require('better-sqlite3'))(file);
        legacy.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);');
        const record = legacy.prepare('INSERT INTO schema_migrations VALUES (?, ?)');
        for (const version of ['001_init', '003_reminder_fires']) {
            legacy.exec(fs.readFileSync(path.join(migrations, `${version}.sql`), 'utf8'));
        }
        for (const version of fs.readdirSync(migrations).map(f => f.replace(/\.(sql|js)$/, ''))) {
            if (version !== '010_fire_status') record.run(version, '2026-01-01T00:00:00.000Z');
        }

        const insert = legacy.prepare(
            'INSERT INTO reminder_fires (event_id, fire_at, status, recorded_at) VALUES (?, ?, ?, ?)'
        );
        insert.run('e1', '2026-09-15T12:00:00.000Z', 'sent', '2026-09-15T12:00:01.000Z');
        insert.run('e2', '2026-09-15T13:00:00.000Z', 'missed', '2026-09-15T13:00:01.000Z');
        legacy.close();

        const upgraded = openDb(file);
        assert.deepEqual(
            upgraded.prepare('SELECT event_id, status, recorded_at FROM reminder_fires ORDER BY event_id').all(),
            [
                { event_id: 'e1', status: 'sent', recorded_at: '2026-09-15T12:00:01.000Z' },
                { event_id: 'e2', status: 'missed', recorded_at: '2026-09-15T13:00:01.000Z' }
            ]
        );

        // The new values are accepted, and the primary key and index survived the
        // rebuild — a rebuild that silently dropped either would look fine here
        // until a restart started duplicating reminders.
        upgraded
            .prepare('INSERT INTO reminder_fires VALUES (?, ?, ?, ?)')
            .run('e3', '2026-09-15T14:00:00.000Z', 'failed', '2026-09-15T14:00:01.000Z');
        assert.throws(
            () =>
                upgraded
                    .prepare('INSERT INTO reminder_fires VALUES (?, ?, ?, ?)')
                    .run('e1', '2026-09-15T12:00:00.000Z', 'sent', 'now'),
            /UNIQUE constraint failed/
        );
        assert.ok(
            upgraded
                .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
                .get('idx_reminder_fires_fire_at'),
            'the prune index was recreated'
        );
        closeDb(upgraded);
    });

    // Putting Phase 4 in front of servers that are already using the bot.
    //
    // They created every reminder by hand. The upgrade must not move one of them, and
    // must not start sending anything they did not ask for — which is a stronger
    // claim than "the migrations apply", and the one worth testing.
    describe('upgrading a server that is already in production', () => {
        // A database as it is before Phase 4: schema at 005, hand-built events only.
        function productionAt005() {
            const file = path.join(dir, 'prod.db');
            const migrations = path.join(__dirname, '../../src/storage/migrations');
            const legacy = new (require('better-sqlite3'))(file);

            legacy.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);');
            for (const v of ['001_init', '002_guild_name', '003_reminder_fires', '005_cycle_and_anchors']) {
                legacy.exec(fs.readFileSync(path.join(migrations, `${v}.sql`), 'utf8'));
            }
            const rec = legacy.prepare('INSERT INTO schema_migrations VALUES (?, ?)');
            for (const v of [
                '001_init',
                '002_guild_name',
                '003_reminder_fires',
                '004_utc_only',
                '005_cycle_and_anchors'
            ]) {
                rec.run(v, '2026-01-01T00:00:00.000Z');
            }

            const now = new Date().toISOString();
            legacy
                .prepare(
                    'INSERT INTO guilds (guild_id, channel_id, start_date, created_at, updated_at) VALUES (?,?,?,?,?)'
                )
                .run('prod-1', 'general', '2026-06-28', now, now);

            const ins = legacy.prepare(
                'INSERT INTO events (id, guild_id, name, emoji, type, time, lead, interval_hours, days, enabled, position)' +
                    ' VALUES (@id,@g,@n,@e,@t,@time,@lead,@iv,@days,1,@p)'
            );
            // Two real ones, from a live server's own config: an interval with a lead,
            // and a daily deliberately set to fire ON time.
            ins.run({
                id: 'e1',
                g: 'prod-1',
                n: 'Bear 1',
                e: '🐻',
                t: 'interval',
                time: '12:00',
                lead: 10,
                iv: 48,
                days: '[]',
                p: 0
            });
            ins.run({
                id: 'e2',
                g: 'prod-1',
                n: 'Alliance Champ',
                e: '🛡️',
                t: 'daily',
                time: '17:29',
                lead: 0,
                iv: 48,
                days: '[]',
                p: 1
            });
            legacy.close();

            return openDb(file);
        }

        test('every hand-built event keeps its time, its lead and its wording', () => {
            const db = productionAt005();
            const rows = db
                .prepare('SELECT name, time, lead, lead_override, notify FROM events ORDER BY position')
                .all();

            assert.deepEqual(rows, [
                { name: 'Bear 1', time: '12:00', lead: 10, lead_override: 10, notify: 'reminder' },
                // lead 0 means "on time", chosen by a person. The server-wide default
                // of 10 must not swallow it — the backfill into `lead_override` is
                // what stops that, and this is the regression it guards.
                { name: 'Alliance Champ', time: '17:29', lead: 0, lead_override: 0, notify: 'reminder' }
            ]);
            closeDb(db);
        });

        test('and is not told it needs times it has already got', () => {
            const db = productionAt005();
            // `time_confirmed DEFAULT 1`: an existing event has an hour someone chose.
            assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events WHERE time_confirmed = 0').get().n, 0);
            closeDb(db);
        });

        test('the daily summary is OFF for them, and on for whoever arrives next', () => {
            const db = productionAt005();
            const enabled = id => db.prepare('SELECT digest_enabled AS e FROM guilds WHERE guild_id = ?').get(id).e;

            assert.equal(enabled('prod-1'), 0, 'a server that predates the feature is not opted in');

            const now = new Date().toISOString();
            db.prepare('INSERT INTO guilds (guild_id, created_at, updated_at) VALUES (?,?,?)').run('new-1', now, now);
            assert.equal(enabled('new-1'), 1, 'but a server joining afterwards gets it');
            closeDb(db);
        });

        // The column is the mechanism; SILENCE is the claim — so this goes through the
        // real scheduler rather than through `buildDigest`, which renders a summary
        // whether or not the server wants one. The gate is `digestsDue`.
        test('so nothing is actually sent to them', async () => {
            const db = productionAt005();
            const { createGuildsRepo } = require('../../src/storage/repos/guilds');
            const { createReminderScheduler } = require('../../src/scheduler/reminderScheduler');
            const { createMemoryGuildConfigStore } = require('../helpers/fakeContext');
            const { silentLogger } = require('../../src/lib/logger');

            const config = await createGuildsRepo(db).load('prod-1');
            const sent = [];
            const clockRef = { now: new Date('2026-10-14T07:59:30.000Z') };

            const scheduler = createReminderScheduler({
                client: { channels: { fetch: async id => ({ name: id, send: async c => sent.push(c) }) } },
                store: createMemoryGuildConfigStore({ 'prod-1': config }),
                logger: silentLogger,
                clock: () => clockRef.now
            });
            scheduler.schedule('prod-1', config);

            await scheduler.tick(); // baseline
            clockRef.now = new Date('2026-10-14T08:00:30.000Z'); // across a summary time
            await scheduler.tick();

            assert.deepEqual(sent, [], 'no summary, and so no @everyone ping');
            scheduler.stop();
            closeDb(db);
        });

        test('while their own reminders still fire, so the silence is not vacuous', async () => {
            const db = productionAt005();
            const { createGuildsRepo } = require('../../src/storage/repos/guilds');
            const { nextFireAfter } = require('../../src/domain/schedule');
            const { setupSteps } = require('../../src/domain/setup');
            const { buildPanel } = require('../../src/discord/ui/panel');

            const config = await createGuildsRepo(db).load('prod-1');

            for (const ev of config.events) {
                assert.ok(nextFireAfter(ev, config, new Date()), `${ev.name} stopped firing`);
            }
            // And the server is not dragged into a flow it does not need.
            assert.deepEqual(setupSteps(config, new Date()), []);
            assert.ok(buildPanel(config, new Date()).embeds[0].toJSON().description.includes('Bear 1'));
            closeDb(db);
        });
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
