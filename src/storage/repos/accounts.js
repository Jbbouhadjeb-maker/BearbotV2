const { randomUUID } = require('crypto');

// Kingshot accounts registered by Discord users. Player IDs are unique across all
// users (enforced by the schema as well as by the handlers).
function createAccountsRepo(db) {
    const selectByUser = db.prepare('SELECT * FROM accounts WHERE discord_user_id = ? ORDER BY created_at, rowid');
    const selectByUserAndId = db.prepare('SELECT * FROM accounts WHERE discord_user_id = ? AND id = ?');
    const selectByPlayerId = db.prepare('SELECT * FROM accounts WHERE player_id = ?');
    const countForUser = db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE discord_user_id = ?');
    const insert = db.prepare(`
        INSERT INTO accounts (id, discord_user_id, name, player_id, kingdom, created_at, updated_at)
        VALUES (@id, @discordUserId, @name, @playerId, @kingdom, @now, @now)
    `);
    const update = db.prepare(`
        UPDATE accounts SET name = @name, player_id = @playerId, kingdom = @kingdom, updated_at = @now
        WHERE discord_user_id = @discordUserId AND id = @id
    `);
    const remove = db.prepare('DELETE FROM accounts WHERE discord_user_id = ? AND id = ?');

    function rowToAccount(row) {
        return row
            ? {
                  id: row.id,
                  name: row.name,
                  playerId: row.player_id,
                  kingdom: row.kingdom,
                  createdAt: row.created_at,
                  updatedAt: row.updated_at
              }
            : row;
    }

    async function getUserAccounts(discordUserId) {
        return selectByUser.all(discordUserId).map(rowToAccount);
    }

    async function addAccount(discordUserId, playerId, kingdom, name = null) {
        const now = new Date().toISOString();
        const account = {
            id: randomUUID(),
            discordUserId,
            name: name || `Account ${countForUser.get(discordUserId).n + 1}`,
            playerId,
            kingdom,
            now
        };
        insert.run(account);
        return rowToAccount(selectByUserAndId.get(discordUserId, account.id));
    }

    async function updateAccount(discordUserId, accountId, updates) {
        const current = selectByUserAndId.get(discordUserId, accountId);
        if (!current) return null;
        update.run({
            id: accountId,
            discordUserId,
            name: updates.name ?? current.name,
            playerId: updates.playerId ?? current.player_id,
            kingdom: updates.kingdom ?? current.kingdom,
            now: new Date().toISOString()
        });
        return rowToAccount(selectByUserAndId.get(discordUserId, accountId));
    }

    async function removeAccount(discordUserId, accountId) {
        return remove.run(discordUserId, accountId).changes > 0;
    }

    async function findAccount(discordUserId, accountId) {
        return rowToAccount(selectByUserAndId.get(discordUserId, accountId)) ?? null;
    }

    async function findAccountByPlayerId(playerId) {
        const row = selectByPlayerId.get(playerId);
        return row ? { discordUserId: row.discord_user_id, account: rowToAccount(row) } : null;
    }

    return { getUserAccounts, addAccount, updateAccount, removeAccount, findAccount, findAccountByPlayerId };
}

module.exports = { createAccountsRepo };
