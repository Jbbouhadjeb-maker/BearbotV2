const { loadEnv } = require('../../src/config/env');
const { getGuildConfig } = require('../../src/domain/guildConfig');
const { silentLogger } = require('../../src/lib/logger');

// In-memory equivalent of storage/guildConfigStore.
function createMemoryGuildConfigStore(initial = {}) {
    let data = structuredClone(initial);
    return {
        loadAll: () => structuredClone(data),
        load: guildId => getGuildConfig(structuredClone(data), guildId),
        save: (guildId, config) => {
            data[guildId] = structuredClone(config);
        },
        dump: () => data
    };
}

// In-memory equivalent of storage/jsonStorage's account API
// (kept honest by test/integration/accountStorage.contract.test.js).
function createMemoryAccounts() {
    const users = {};
    let seq = 0;
    const copy = a => (a ? { ...a } : a);

    return {
        ensureDataDir() {},
        getUserAccounts: userId => (users[userId]?.accounts ?? []).map(copy),
        addAccount(userId, playerId, kingdom, name = null) {
            users[userId] ??= { accounts: [] };
            const now = new Date().toISOString();
            const account = {
                id: `acc-${++seq}`,
                name: name || `Account ${users[userId].accounts.length + 1}`,
                playerId,
                kingdom,
                createdAt: now,
                updatedAt: now
            };
            users[userId].accounts.push(account);
            return copy(account);
        },
        updateAccount(userId, accountId, updates) {
            const account = users[userId]?.accounts.find(a => a.id === accountId);
            if (!account) return null;
            Object.assign(account, updates, { updatedAt: new Date().toISOString() });
            return copy(account);
        },
        removeAccount(userId, accountId) {
            const list = users[userId]?.accounts;
            if (!list) return false;
            const before = list.length;
            users[userId].accounts = list.filter(a => a.id !== accountId);
            return users[userId].accounts.length < before;
        },
        // Mirrors jsonStorage: null for an unknown user, undefined for an unknown account.
        findAccount: (userId, accountId) =>
            users[userId] ? copy(users[userId].accounts.find(a => a.id === accountId)) : null,
        findAccountByPlayerId(playerId) {
            for (const [discordUserId, user] of Object.entries(users)) {
                const account = user.accounts.find(a => a.playerId === playerId);
                if (account) return { discordUserId, account: copy(account) };
            }
            return null;
        }
    };
}

function createFakeScheduler() {
    const calls = [];
    return {
        calls,
        schedule: (guildId, config) => calls.push({ method: 'schedule', guildId, config: structuredClone(config) }),
        clear: guildId => calls.push({ method: 'clear', guildId }),
        clearAll: () => calls.push({ method: 'clearAll' }),
        jobsFor: () => []
    };
}

function createFakePanels() {
    const calls = [];
    return {
        calls,
        set: (guildId, message) => calls.push({ method: 'set', guildId, message }),
        refresh: async (guildId, config) => calls.push({ method: 'refresh', guildId, config: structuredClone(config) })
    };
}

function createFakeGiftCodes({ codes = {}, stats = {} } = {}) {
    return {
        codes,
        getAllCodes: () => codes,
        getCodeStatus: code => codes[code] || null,
        getStats: () => ({
            lastScanTime: null,
            scanCount: 0,
            totalCodesFound: 0,
            totalUniqueCodesInDb: Object.keys(codes).length,
            newCodes: 0,
            activeCodes: 0,
            expiredCodes: 0,
            lastError: null,
            ...stats
        }),
        scanSources: async () => []
    };
}

function createFakeRedeemer(resultFor = () => ({ status: 'success', message: 'Redeemed!' })) {
    const calls = [];
    return {
        calls,
        async redeemCode(code, playerId, kingdom) {
            calls.push({ code, playerId, kingdom });
            return resultFor({ code, playerId, kingdom });
        },
        initialize: async () => calls.push({ method: 'initialize' }),
        shutdown: async () => calls.push({ method: 'shutdown' })
    };
}

function createTestContext({ guilds = {}, envVars = {}, ...overrides } = {}) {
    return {
        env: loadEnv({ DC_TOKEN: 'test-token', ...envVars }),
        logger: silentLogger,
        client: null,
        guildConfigs: createMemoryGuildConfigStore(guilds),
        scheduler: createFakeScheduler(),
        panels: createFakePanels(),
        accounts: createMemoryAccounts(),
        giftCodes: createFakeGiftCodes(),
        redeemer: createFakeRedeemer(),
        ...overrides
    };
}

module.exports = {
    createMemoryGuildConfigStore,
    createMemoryAccounts,
    createFakeScheduler,
    createFakePanels,
    createFakeGiftCodes,
    createFakeRedeemer,
    createTestContext
};
