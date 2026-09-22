const fs = require('fs');
const path = require('path');

const { getGuildConfig } = require('../domain/guildConfig');
const { createGuildsRepo } = require('./repos/guilds');
const { createMetaRepo } = require('./repos/meta');

const IMPORT_MARKER = 'json_imported';

const DEFAULT_SOURCES = {
    config: './config.json',
    players: path.join('./data', 'players.json'),
    giftCodes: path.join('./data', 'giftcodes.json')
};

function readJson(file) {
    if (!fs.existsSync(file)) return null;
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

function hasLegacyFiles(files = DEFAULT_SOURCES) {
    return Object.values(files).some(file => fs.existsSync(file));
}

// One-time copy of config.json + data/*.json into SQLite. The source files are
// left untouched, so the old bot can still be started from the same checkout.
async function importJson(db, { files = DEFAULT_SOURCES, logger = console, dryRun = false } = {}) {
    const guilds = createGuildsRepo(db);
    const meta = createMetaRepo(db);
    const counts = { guilds: 0, events: 0, accounts: 0, giftCodes: 0, redeemAttempts: 0, skipped: [] };

    const config = readJson(files.config) ?? {};
    const players = readJson(files.players) ?? {};
    const giftCodes = readJson(files.giftCodes) ?? {};

    const insertAccount = db.prepare(`
        INSERT INTO accounts (id, discord_user_id, name, player_id, kingdom, created_at, updated_at)
        VALUES (@id, @discordUserId, @name, @playerId, @kingdom, @createdAt, @updatedAt)
    `);
    const insertCode = db.prepare(`
        INSERT OR IGNORE INTO gift_codes (code, first_seen_at, last_seen_at, source, source_url, status)
        VALUES (@code, @firstSeenAt, @lastSeenAt, @source, @sourceUrl, @status)
    `);
    const insertAttempt = db.prepare(`
        INSERT OR IGNORE INTO redeem_attempts (code, player_id, kingdom, status, message, attempted_at)
        VALUES (@code, @playerId, @kingdom, @status, @message, @attemptedAt)
    `);

    // better-sqlite3 transactions are synchronous, so the guild repo's async save
    // is unwrapped here: its statements run synchronously underneath.
    const run = db.transaction(() => {
        for (const guildId of Object.keys(config)) {
            guilds.save(guildId, getGuildConfig(config, guildId));
            counts.guilds++;
            counts.events += (config[guildId].events ?? []).length;
        }

        for (const [discordUserId, user] of Object.entries(players)) {
            for (const account of user?.accounts ?? []) {
                const now = new Date().toISOString();
                try {
                    insertAccount.run({
                        id: account.id,
                        discordUserId,
                        name: account.name,
                        playerId: account.playerId,
                        kingdom: account.kingdom,
                        createdAt: account.createdAt ?? now,
                        updatedAt: account.updatedAt ?? now
                    });
                    counts.accounts++;
                } catch (err) {
                    // A duplicate Player ID must not abort the rest of the import.
                    counts.skipped.push(`account ${account.playerId} (${discordUserId}): ${err.message}`);
                    logger.warn?.(`⚠️  Skipped account ${account.playerId} for ${discordUserId}: ${err.message}`);
                }
            }
        }

        for (const [code, data] of Object.entries(giftCodes)) {
            const normalized = String(code).trim().toUpperCase();
            const now = new Date().toISOString();
            insertCode.run({
                code: normalized,
                firstSeenAt: data.firstSeenAt ?? now,
                lastSeenAt: data.lastSeenAt ?? data.firstSeenAt ?? now,
                source: data.source ?? 'unknown',
                sourceUrl: data.sourceUrl ?? null,
                status: data.status ?? 'new'
            });
            counts.giftCodes++;

            for (const attempt of Object.values(data.redeemResults ?? {})) {
                insertAttempt.run({
                    code: normalized,
                    playerId: attempt.playerId,
                    kingdom: attempt.kingdom,
                    status: attempt.status,
                    message: attempt.message ?? '',
                    attemptedAt: attempt.timestamp ?? now
                });
                counts.redeemAttempts++;
            }
        }

        meta.set(IMPORT_MARKER, new Date().toISOString());
        if (dryRun) throw new DryRunComplete();
    });

    try {
        run();
    } catch (err) {
        if (!(err instanceof DryRunComplete)) throw err;
    }

    return counts;
}

// Thrown to roll back the whole import transaction in --dry-run mode.
class DryRunComplete extends Error {}

// Runs the import on first start only, and only when there is something to import.
async function importJsonIfNeeded(db, options = {}) {
    const meta = createMetaRepo(db);
    if (await meta.get(IMPORT_MARKER)) return null;
    if (!hasLegacyFiles(options.files ?? DEFAULT_SOURCES)) return null;

    const counts = await importJson(db, options);
    options.logger?.info?.(
        `📥 Imported ${counts.guilds} guild(s), ${counts.events} event(s), ${counts.accounts} account(s), ` +
            `${counts.giftCodes} gift code(s) from JSON`
    );
    return counts;
}

module.exports = { importJson, importJsonIfNeeded, hasLegacyFiles, IMPORT_MARKER, DEFAULT_SOURCES };
