const util = require('util');

const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };

// Minimal levelled logger. Text output keeps the existing "[ISO timestamp] message" style;
// JSON output emits one object per line for log collectors.
function createLogger({ level = 'info', format = 'text', sink = console, clock = () => new Date() } = {}) {
    const threshold = LEVEL_ORDER[level] ?? LEVEL_ORDER.info;

    function write(lvl, args) {
        if (LEVEL_ORDER[lvl] < threshold) return;
        const ts = clock().toISOString();
        const method = lvl === 'error' ? 'error' : lvl === 'warn' ? 'warn' : 'log';
        if (format === 'json') {
            sink[method](JSON.stringify({ ts, level: lvl, msg: util.format(...args) }));
        } else {
            sink[method](`[${ts}]`, ...args);
        }
    }

    return {
        debug: (...args) => write('debug', args),
        info: (...args) => write('info', args),
        warn: (...args) => write('warn', args),
        error: (...args) => write('error', args)
    };
}

// Swallows everything; handy for tests.
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

module.exports = { createLogger, silentLogger };
