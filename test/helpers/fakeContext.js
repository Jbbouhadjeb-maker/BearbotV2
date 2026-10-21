const { loadEnv } = require('../../src/config/env');
const { getGuildConfig } = require('../../src/domain/guildConfig');
const { silentLogger } = require('../../src/lib/logger');

// In-memory equivalent of storage/repos/guilds
// (kept honest by test/integration/storage.contract.test.js).
function createMemoryGuildConfigStore(initial = {}) {
    let data = structuredClone(initial);
    const panels = new Map();
    const names = new Map();
    return {
        loadAll: () => structuredClone(data),
        load: async guildId => ({
            ...getGuildConfig(structuredClone(data), guildId),
            name: names.get(guildId) ?? null
        }),
        save: async (guildId, config) => {
            data[guildId] = structuredClone(config);
        },
        listGuildIds: async () => Object.keys(data),
        setName: async (guildId, name) => {
            if (!name || names.get(guildId) === name) return false;
            names.set(guildId, name);
            return true;
        },
        getName: async guildId => names.get(guildId) ?? null,
        setPanel: async (guildId, channelId, messageId) => {
            if (!channelId || !messageId) panels.delete(guildId);
            else panels.set(guildId, { channelId, messageId });
        },
        getPanel: async guildId => panels.get(guildId) ?? null,
        dump: () => data
    };
}

// In-memory equivalent of storage/repos/meta.
function createMemoryMeta(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        get: async key => values.get(key) ?? null,
        set: async (key, value) => {
            values.set(key, value);
        },
        remove: async key => {
            values.delete(key);
        },
        dump: () => Object.fromEntries(values)
    };
}

// In-memory equivalent of storage/repos/accounts
// (kept honest by test/integration/storage.contract.test.js).
function createMemoryAccounts() {
    const users = {};
    let seq = 0;
    const copy = a => (a ? { ...a } : a);

    return {
        getUserAccounts: async userId => (users[userId]?.accounts ?? []).map(copy),
        async addAccount(userId, playerId, kingdom, name = null) {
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
        async updateAccount(userId, accountId, updates) {
            const account = users[userId]?.accounts.find(a => a.id === accountId);
            if (!account) return null;
            Object.assign(account, updates, { updatedAt: new Date().toISOString() });
            return copy(account);
        },
        async removeAccount(userId, accountId) {
            const list = users[userId]?.accounts;
            if (!list) return false;
            const before = list.length;
            users[userId].accounts = list.filter(a => a.id !== accountId);
            return users[userId].accounts.length < before;
        },
        findAccount: async (userId, accountId) => copy(users[userId]?.accounts.find(a => a.id === accountId)) ?? null,
        async findAccountByPlayerId(playerId) {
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
        jobsFor: () => [],
        catchUpPrompts: async guildId => {
            calls.push({ method: 'catchUpPrompts', guildId });
            return 0;
        }
    };
}

function createFakePanels() {
    const calls = [];
    return {
        calls,
        set: (guildId, message) => calls.push({ method: 'set', guildId, message }),
        refresh: async (guildId, config) => calls.push({ method: 'refresh', guildId, config: structuredClone(config) }),
        forget: async guildId => calls.push({ method: 'forget', guildId })
    };
}

function createFakeGiftCodes({ codes = {}, stats = {} } = {}) {
    return {
        codes,
        getAllCodes: async () => codes,
        getCodeStatus: async code => codes[code] || null,
        getStats: async () => ({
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

// A Discord client that records what would have been posted, for the handlers
// that send to a channel rather than replying to an interaction.
function createFakeClient() {
    const sent = [];
    return {
        sent,
        channels: {
            fetch: async id => ({
                id,
                name: `chan-${id}`,
                isTextBased: () => true,
                send: async content => sent.push({ channelId: id, content })
            })
        }
    };
}

function createTestContext({ guilds = {}, envVars = {}, ...overrides } = {}) {
    return {
        env: loadEnv({ DC_TOKEN: 'test-token', ...envVars }),
        logger: silentLogger,
        client: createFakeClient(),
        guildConfigs: createMemoryGuildConfigStore(guilds),
        meta: createMemoryMeta(),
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
    createMemoryMeta,
    createMemoryAccounts,
    createFakeScheduler,
    createFakePanels,
    createFakeGiftCodes,
    createFakeRedeemer,
    createFakeClient,
    createTestContext
};
