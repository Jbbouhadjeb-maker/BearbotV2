// Migration 004 converts a guild that was not on UTC so its reminders keep
// landing at the same real-world moment. Getting this wrong moves every
// reminder for that server, so it is tested against Asia/Jakarta (the timezone
// the fixtures use) and then across the zones real alliances live in — east and
// west of UTC, with and without daylight saving.
const { afterEach, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Database = require('better-sqlite3');

const { firesInRange } = require('../../src/domain/schedule');
const { tzOffsetMs } = require('../../src/lib/time');
const { closeDb, openDb } = require('../../src/storage/db');
const { createGuildsRepo } = require('../../src/storage/repos/guilds');

const MIGRATIONS = path.join(__dirname, '..', '..', 'src', 'storage', 'migrations');
const GID = 'g-jakarta';
const TZ = 'Asia/Jakarta'; // UTC+7

let dir;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bearbot-utc-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// A database as it stood before 004: schema through 003, with a non-UTC guild.
function legacyDb({ timezone = TZ, startDate = '2026-09-01', events = [] } = {}) {
    const file = path.join(dir, 'legacy.db');
    const db = new Database(file);
    for (const version of ['001_init', '002_guild_name', '003_reminder_fires']) {
        db.exec(fs.readFileSync(path.join(MIGRATIONS, `${version}.sql`), 'utf8'));
    }
    db.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const record = db.prepare('INSERT INTO schema_migrations VALUES (?, ?)');
    for (const v of ['001_init', '002_guild_name', '003_reminder_fires']) record.run(v, '2026-01-01T00:00:00.000Z');

    const now = new Date().toISOString();
    db.prepare(
        'INSERT INTO guilds (guild_id, channel_id, timezone, start_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(GID, 'chan', timezone, startDate, now, now);

    const insert = db.prepare(`
        INSERT INTO events (id, guild_id, name, emoji, type, time, lead, interval_hours, days, date, enabled, position)
        VALUES (@id, @guildId, @name, '🐻', @type, @time, @lead, @intervalHours, @days, @date, 1, @position)
    `);
    events.forEach((ev, position) =>
        insert.run({
            guildId: GID,
            lead: 0,
            intervalHours: 48,
            days: '[]',
            date: null,
            ...ev,
            position
        })
    );
    db.close();
    return file;
}

const eventRows = db => db.prepare('SELECT id, type, time, days, date FROM events ORDER BY position').all();

describe('migration 004 — UTC only', () => {
    test('a local time becomes the equivalent UTC time', () => {
        const file = legacyDb({ events: [{ id: 'daily', name: 'Arena', type: 'daily', time: '23:50' }] });

        const db = openDb(file);

        // 23:50 in Jakarta is 16:50 UTC the same day.
        assert.equal(eventRows(db)[0].time, '16:50');
        closeDb(db);
    });

    test('the same real-world instant fires before and after', async () => {
        const file = legacyDb({ events: [{ id: 'daily', name: 'Arena', type: 'daily', time: '23:50' }] });

        // What the old rules would have produced: 23:50 Jakarta on 15 Sep.
        const expected = new Date('2026-09-15T16:50:00.000Z');

        const db = openDb(file);
        const config = await createGuildsRepo(db).load(GID);
        const fires = firesInRange(
            config.events[0],
            config,
            new Date('2026-09-15T00:00:00.000Z'),
            new Date('2026-09-16T00:00:00.000Z')
        );

        assert.deepEqual(
            fires.map(f => f.toISOString()),
            [expected.toISOString()],
            'the reminder still lands at the same moment'
        );
        closeDb(db);
    });

    // 01:00 Monday in Jakarta is 18:00 Sunday in UTC — the weekday has to move
    // with the time, or a weekly reminder lands a day late forever.
    test('a weekday moves when the conversion crosses midnight', () => {
        const file = legacyDb({
            events: [{ id: 'weekly', name: 'Raid', type: 'weekly', time: '01:00', days: '[1]' }]
        });

        const db = openDb(file);
        const row = eventRows(db)[0];

        assert.equal(row.time, '18:00');
        assert.deepEqual(JSON.parse(row.days), [0], 'Monday 01:00 local is Sunday 18:00 UTC');
        closeDb(db);
    });

    test('a one-time date moves with its time', () => {
        const file = legacyDb({
            events: [{ id: 'once', name: 'Launch', type: 'once', time: '02:00', date: '2026-10-05' }]
        });

        const db = openDb(file);
        const row = eventRows(db)[0];

        assert.equal(row.time, '19:00');
        assert.equal(row.date, '2026-10-04', '02:00 on the 5th local is 19:00 on the 4th UTC');
        closeDb(db);
    });

    test('the interval anchor moves with the same shift', () => {
        const file = legacyDb({
            startDate: '2026-09-01',
            events: [{ id: 'bear', name: 'Bear', type: 'interval', time: '01:30', intervalHours: 48 }]
        });

        const db = openDb(file);

        assert.equal(eventRows(db)[0].time, '18:30');
        assert.equal(
            db.prepare('SELECT start_date FROM guilds WHERE guild_id = ?').get(GID).start_date,
            '2026-08-31',
            'the anchor follows the reminder onto the previous UTC day'
        );
        closeDb(db);
    });

    test('a guild already on UTC is left exactly as it was', () => {
        const file = legacyDb({
            timezone: 'UTC',
            events: [
                { id: 'a', name: 'A', type: 'daily', time: '12:00' },
                { id: 'b', name: 'B', type: 'weekly', time: '23:00', days: '[1,4]' }
            ]
        });

        const db = openDb(file);
        const rows = eventRows(db);

        assert.deepEqual(
            rows.map(r => [r.time, r.days]),
            [
                ['12:00', '[]'],
                ['23:00', '[1,4]']
            ]
        );
        closeDb(db);
    });

    test('the timezone column is gone afterwards, with the data intact', () => {
        const file = legacyDb({ events: [{ id: 'daily', name: 'Arena', type: 'daily', time: '23:50' }] });

        const db = openDb(file);
        const columns = db
            .prepare('PRAGMA table_info(guilds)')
            .all()
            .map(c => c.name);

        assert.equal(columns.includes('timezone'), false);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM guilds').get().n, 1);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
        closeDb(db);
    });

    test('re-opening the database does not convert twice', () => {
        const file = legacyDb({ events: [{ id: 'daily', name: 'Arena', type: 'daily', time: '23:50' }] });

        let db = openDb(file);
        const once = eventRows(db)[0].time;
        closeDb(db);

        db = openDb(file);
        assert.equal(eventRows(db)[0].time, once, 'migrations only run once');
        closeDb(db);
    });
});

// Expected values are stated outright rather than computed, so a bug in the
// conversion cannot quietly agree with a bug in the test. Offsets verified
// against the IANA database: Europe +1/+2 (DST), New York -5/-4 (DST),
// Sao Paulo -3 (DST abolished in 2019), Tokyo/Seoul +9, Shanghai +8.
const ZONES = [
    { tz: 'Europe/Paris', label: 'France', winter: '22:50', winterShift: 0, summer: '21:50' },
    { tz: 'Europe/Zagreb', label: 'Croatia', winter: '22:50', winterShift: 0, summer: '21:50' },
    { tz: 'Europe/Berlin', label: 'Germany', winter: '22:50', winterShift: 0, summer: '21:50' },
    { tz: 'America/New_York', label: 'US east coast', winter: '04:50', winterShift: 1, summer: '03:50' },
    { tz: 'America/Sao_Paulo', label: 'Brazil', winter: '02:50', winterShift: 1, summer: '02:50' },
    { tz: 'Asia/Tokyo', label: 'Japan', winter: '14:50', winterShift: 0, summer: '14:50' },
    { tz: 'Asia/Seoul', label: 'Korea', winter: '14:50', winterShift: 0, summer: '14:50' },
    { tz: 'Asia/Shanghai', label: 'China', winter: '15:50', winterShift: 0, summer: '15:50' }
];

describe('migration 004 — across the zones alliances actually live in', () => {
    for (const { tz, label, winter } of ZONES) {
        test(`${label} (${tz}): a 23:50 reminder converts correctly`, () => {
            // start_date is what the migration reads the offset from, so a
            // January anchor converts at the winter offset.
            const file = legacyDb({
                timezone: tz,
                startDate: '2026-01-15',
                events: [{ id: 'daily', name: 'Arena', type: 'daily', time: '23:50' }]
            });

            const db = openDb(file);
            assert.equal(eventRows(db)[0].time, winter);
            closeDb(db);
        });

        test(`${label} (${tz}): the reminder still fires at the same instant`, async () => {
            const file = legacyDb({
                timezone: tz,
                startDate: '2026-01-15',
                events: [{ id: 'daily', name: 'Arena', type: 'daily', time: '23:50' }]
            });

            // The instant 23:50 local on 15 January represents, computed from
            // the IANA data rather than from the migration's own arithmetic.
            const guess = Date.UTC(2026, 0, 15, 23, 50);
            const expected = new Date(guess - tzOffsetMs(new Date(guess), tz));

            const db = openDb(file);
            const config = await createGuildsRepo(db).load(GID);
            const fires = firesInRange(
                config.events[0],
                config,
                new Date('2026-01-15T00:00:00.000Z'),
                new Date('2026-01-17T00:00:00.000Z')
            );

            assert.ok(
                fires.some(f => f.toISOString() === expected.toISOString()),
                `expected a fire at ${expected.toISOString()}, got ${fires.map(f => f.toISOString())}`
            );
            closeDb(db);
        });
    }

    // West of UTC, a late-evening local time belongs to the following UTC day,
    // so a weekly event has to move a weekday with it.
    for (const { tz, label, winterShift } of ZONES.filter(z => z.winterShift !== 0)) {
        test(`${label} (${tz}): a Monday 23:50 weekly becomes Tuesday in UTC`, () => {
            const file = legacyDb({
                timezone: tz,
                startDate: '2026-01-15',
                events: [{ id: 'weekly', name: 'Raid', type: 'weekly', time: '23:50', days: '[1]' }]
            });

            const db = openDb(file);
            assert.deepEqual(JSON.parse(eventRows(db)[0].days), [(1 + winterShift) % 7]);
            closeDb(db);
        });
    }

    // Daylight saving is the one thing UTC-only genuinely gives up: a recurring
    // local time maps to a single UTC time, fixed at the offset in force when
    // the conversion ran. This test exists to document that, not to hide it.
    for (const { tz, label, winter, summer } of ZONES.filter(z => z.winter !== z.summer)) {
        test(`${label} (${tz}): conversion follows the offset at the anchor date`, () => {
            const inJanuary = legacyDb({
                timezone: tz,
                startDate: '2026-01-15',
                events: [{ id: 'd', name: 'Arena', type: 'daily', time: '23:50' }]
            });
            const dbWinter = openDb(inJanuary);
            assert.equal(eventRows(dbWinter)[0].time, winter, 'a winter anchor converts at the winter offset');
            closeDb(dbWinter);

            fs.rmSync(path.join(dir, 'legacy.db'));
            const inJuly = legacyDb({
                timezone: tz,
                startDate: '2026-07-15',
                events: [{ id: 'd', name: 'Arena', type: 'daily', time: '23:50' }]
            });
            const dbSummer = openDb(inJuly);
            assert.equal(eventRows(dbSummer)[0].time, summer, 'a summer anchor converts at the summer offset');
            closeDb(dbSummer);
        });
    }
});
