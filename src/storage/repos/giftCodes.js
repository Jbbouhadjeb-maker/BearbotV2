// Gift codes and their per-account redemption attempts. `get`/`list` rebuild the
// `redeemResults` map the UI and the redeemer already expect.
function createGiftCodesRepo(db) {
    const selectCode = db.prepare('SELECT * FROM gift_codes WHERE code = ?');
    const selectAll = db.prepare('SELECT * FROM gift_codes ORDER BY first_seen_at, code');
    const selectAttempts = db.prepare('SELECT * FROM redeem_attempts WHERE code = ?');
    const selectAllAttempts = db.prepare('SELECT * FROM redeem_attempts');
    const insertCode = db.prepare(`
        INSERT INTO gift_codes (code, first_seen_at, last_seen_at, source, source_url)
        VALUES (@code, @now, @now, @source, @sourceUrl)
        ON CONFLICT (code) DO UPDATE SET last_seen_at = excluded.last_seen_at
    `);
    const setStatus = db.prepare('UPDATE gift_codes SET status = ? WHERE code = ?');
    const insertAttempt = db.prepare(`
        INSERT INTO redeem_attempts (code, player_id, kingdom, status, message, attempted_at)
        VALUES (@code, @playerId, @kingdom, @status, @message, @attemptedAt)
        ON CONFLICT (code, player_id, kingdom) DO UPDATE SET
            status = excluded.status,
            message = excluded.message,
            attempted_at = excluded.attempted_at
    `);

    const normalize = code => String(code).trim().toUpperCase();

    function attemptToResult(row) {
        return {
            playerId: row.player_id,
            kingdom: row.kingdom,
            status: row.status,
            message: row.message,
            timestamp: row.attempted_at
        };
    }

    function rowToCode(row, attempts) {
        const redeemResults = {};
        for (const attempt of attempts) {
            redeemResults[`${attempt.player_id}_${attempt.kingdom}`] = attemptToResult(attempt);
        }
        return {
            code: row.code,
            firstSeenAt: row.first_seen_at,
            lastSeenAt: row.last_seen_at,
            source: row.source,
            sourceUrl: row.source_url,
            status: row.status,
            redeemResults
        };
    }

    // `inserted` tells the scanner whether this code is genuinely new, so a code
    // seen by two sources in one scan is counted and announced only once.
    async function upsert(code, { source = 'unknown', sourceUrl = null } = {}) {
        const normalized = normalize(code);
        const existed = selectCode.get(normalized) !== undefined;
        insertCode.run({ code: normalized, now: new Date().toISOString(), source, sourceUrl });
        return { inserted: !existed, code: rowToCode(selectCode.get(normalized), selectAttempts.all(normalized)) };
    }

    async function get(code) {
        const normalized = normalize(code);
        const row = selectCode.get(normalized);
        return row ? rowToCode(row, selectAttempts.all(normalized)) : null;
    }

    // Keyed by code, matching the old giftcodes.json shape.
    async function list() {
        const attemptsByCode = new Map();
        for (const attempt of selectAllAttempts.all()) {
            if (!attemptsByCode.has(attempt.code)) attemptsByCode.set(attempt.code, []);
            attemptsByCode.get(attempt.code).push(attempt);
        }
        const codes = {};
        for (const row of selectAll.all()) {
            codes[row.code] = rowToCode(row, attemptsByCode.get(row.code) ?? []);
        }
        return codes;
    }

    async function updateStatus(code, status) {
        const normalized = normalize(code);
        if (setStatus.run(status, normalized).changes === 0) return null;
        return rowToCode(selectCode.get(normalized), selectAttempts.all(normalized));
    }

    async function recordAttempt(code, playerId, kingdom, result) {
        const normalized = normalize(code);
        if (!selectCode.get(normalized)) return null;
        insertAttempt.run({
            code: normalized,
            playerId,
            kingdom,
            status: result.status,
            message: result.message || '',
            attemptedAt: new Date().toISOString()
        });
        return rowToCode(selectCode.get(normalized), selectAttempts.all(normalized));
    }

    return { upsert, get, list, updateStatus, recordAttempt };
}

module.exports = { createGiftCodesRepo };
