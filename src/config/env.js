const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];
const LOG_FORMATS = ['text', 'json'];

class EnvError extends Error {
    constructor(errors) {
        super(`Invalid environment:\n  - ${errors.join('\n  - ')}`);
        this.name = 'EnvError';
        this.errors = errors;
    }
}

function readString(source, name) {
    const raw = source[name];
    if (raw === undefined) return undefined;
    const trimmed = String(raw).trim();
    return trimmed === '' ? undefined : trimmed;
}

function readBool(source, name, fallback, errors) {
    const raw = readString(source, name);
    if (raw === undefined) return fallback;
    if (/^(1|true|yes|on)$/i.test(raw)) return true;
    if (/^(0|false|no|off)$/i.test(raw)) return false;
    errors.push(`${name} must be true or false (got "${raw}")`);
    return fallback;
}

function readInt(source, name, fallback, { min, max }, errors) {
    const raw = readString(source, name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
        errors.push(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
        return fallback;
    }
    return n;
}

function readEnum(source, name, fallback, allowed, errors) {
    const raw = readString(source, name);
    if (raw === undefined) return fallback;
    const value = raw.toLowerCase();
    if (!allowed.includes(value)) {
        errors.push(`${name} must be one of ${allowed.join(', ')} (got "${raw}")`);
        return fallback;
    }
    return value;
}

// Reads and validates all settings at once so every problem is reported in one go.
function loadEnv(source = process.env) {
    const errors = [];

    const discordToken = readString(source, 'DC_TOKEN');
    if (!discordToken) errors.push('DC_TOKEN is required (add it to your .env file)');

    const devGuildId = readString(source, 'DEV_GUILD_ID') ?? null;
    if (devGuildId && !/^\d{17,20}$/.test(devGuildId)) {
        errors.push(`DEV_GUILD_ID must be a Discord server ID (got "${devGuildId}")`);
    }

    const env = {
        discordToken,
        devGuildId,
        databasePath: readString(source, 'DATABASE_PATH') ?? './data/bearbot.db',
        // Optional: a Discord webhook the bot reports problems to. Unset = no alerts.
        opsWebhookUrl: readString(source, 'OPS_WEBHOOK_URL') ?? null,
        schedulerTickSeconds: readInt(source, 'SCHEDULER_TICK_SECONDS', 30, { min: 5, max: 300 }, errors),
        logLevel: readEnum(source, 'LOG_LEVEL', 'info', LOG_LEVELS, errors),
        logFormat: readEnum(source, 'LOG_FORMAT', 'text', LOG_FORMATS, errors),
        autoRedeemEnabled: readBool(source, 'AUTO_REDEEM_ENABLED', true, errors),
        kingshot: {
            enabled: readBool(source, 'KINGSHOT_ENABLED', true, errors),
            // Minutes between gift-code scans. The old ceiling of 59 came from
            // node-schedule's minute-range rule; a plain interval has no such limit,
            // so the cap is now just "not longer than a day".
            scanIntervalMinutes: readInt(source, 'KINGSHOT_SCAN_INTERVAL', 15, { min: 1, max: 1440 }, errors),
            maxAccountsPerUser: readInt(source, 'KINGSHOT_MAX_ACCOUNTS', 20, { min: 1, max: 25 }, errors),
            notificationChannelId: null // configurable per guild in Phase 5
        }
    };

    if (errors.length) throw new EnvError(errors);
    return Object.freeze(env);
}

module.exports = { loadEnv, EnvError, LOG_LEVELS, LOG_FORMATS };
