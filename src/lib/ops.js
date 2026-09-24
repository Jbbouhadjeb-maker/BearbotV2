const LEVEL_EMOJI = { info: 'ℹ️', warn: '⚠️', error: '🚨' };

const DEFAULTS = {
    flushMs: 5000, // buffer window: collapses a burst into one post
    maxPerFlush: 5, // beyond this, the rest are summarised in one line
    maxLength: 1900 // Discord's message limit is 2000
};

// Sends operational alerts to a Discord webhook.
//
// Deliberately a webhook and not the bot client: it has to work when login
// fails, when the gateway is down, or before the client is ready — which is
// exactly when something has gone wrong worth hearing about.
//
// With no URL configured every call is a no-op, so nothing breaks for anyone
// who has not set one up.
function createOps({
    webhookUrl = null,
    logger = console,
    fetchImpl = globalThis.fetch,
    flushMs = DEFAULTS.flushMs,
    maxPerFlush = DEFAULTS.maxPerFlush,
    name = 'BearTrapBot'
} = {}) {
    const enabled = Boolean(webhookUrl);
    let pending = new Map(); // text → { level, count }
    let timer = null;
    let posting = false;

    function line(level, text, count) {
        const times = count > 1 ? ` **×${count}** in the last ${Math.round(flushMs / 1000)}s` : '';
        return `${LEVEL_EMOJI[level] || 'ℹ️'} ${text}${times}`;
    }

    function render() {
        const entries = [...pending.entries()];
        pending = new Map();

        const shown = entries.slice(0, maxPerFlush).map(([text, { level, count }]) => line(level, text, count));
        const hidden = entries.length - shown.length;
        if (hidden > 0) shown.push(`…and ${hidden} more kind(s) of alert suppressed.`);

        let body = shown.join('\n');
        if (body.length > DEFAULTS.maxLength) body = body.slice(0, DEFAULTS.maxLength - 1) + '…';
        return body;
    }

    async function flush() {
        timer = null;
        if (!pending.size || posting) return;

        const content = render();
        posting = true;
        try {
            const res = await fetchImpl(webhookUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: name, content }),
                signal: AbortSignal.timeout(10_000)
            });

            // fetch only rejects on a network-level failure, so a deleted or
            // mistyped webhook comes back as a perfectly ordinary 404 and the
            // alerting would be silently dead. Say so locally — same one-line
            // treatment as a throw, for the same no-loop reason.
            if (res && res.ok === false) {
                logger.warn?.(`⚠️  ops webhook rejected the alert: HTTP ${res.status}`);
            }
        } catch (err) {
            // Never alert about a failed alert: that is how a broken webhook
            // turns into an infinite loop. A local log line is the end of it.
            logger.warn?.(`⚠️  ops webhook failed: ${err.message}`);
        } finally {
            posting = false;
        }
    }

    // Buffers an alert. Identical texts inside one window collapse into a count,
    // so a crash loop produces one readable message instead of a flood.
    function report(level, text) {
        if (!enabled || !text) return;

        const existing = pending.get(text);
        if (existing) existing.count += 1;
        else pending.set(text, { level, count: 1 });

        if (!timer) {
            timer = setTimeout(() => {
                flush().catch(() => {});
            }, flushMs);
            timer.unref?.(); // never hold the process open just to post an alert
        }
    }

    return {
        enabled,
        info: text => report('info', text),
        warn: text => report('warn', text),
        error: text => report('error', text),
        // Posts whatever is buffered immediately — used on shutdown, so the last
        // words are not lost with the process.
        flush: async () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            await flush();
        },
        pendingCount: () => pending.size
    };
}

// Used when no ops channel is configured, so callers never branch on it.
const silentOps = {
    enabled: false,
    info: () => {},
    warn: () => {},
    error: () => {},
    flush: async () => {},
    pendingCount: () => 0
};

module.exports = { createOps, silentOps };
