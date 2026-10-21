// `quiet` is the only part of this with a choice in it, so it is the part worth
// pinning: it has to drop the Discord calls and keep the write.
//
// It exists because a handler answering with `showModal` cannot defer — a modal has
// to BE the first response — so a panel edit in front of it eats into Discord's
// three-second limit, with nothing available to buy more time.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { persistGuildConfig } = require('../../src/discord/handlers/config/persist');
const { silentLogger } = require('../../src/lib/logger');
const { createFakePanels, createMemoryGuildConfigStore } = require('../helpers/fakeContext');

const GID = 'guild-1';
const CONFIG = { channelId: 'channel-1', events: [] };

function context() {
    const scheduled = [];
    const caughtUp = [];
    return {
        scheduled,
        caughtUp,
        logger: silentLogger,
        guildConfigs: createMemoryGuildConfigStore(),
        panels: createFakePanels(),
        scheduler: {
            schedule: (guildId, config) => scheduled.push({ guildId, config }),
            catchUpPrompts: async guildId => caughtUp.push(guildId)
        }
    };
}

describe('persistGuildConfig', () => {
    test('saves, reschedules, catches up on missed forms and refreshes the panel', async () => {
        const ctx = context();

        await persistGuildConfig(ctx, GID, CONFIG);

        assert.equal(ctx.guildConfigs.dump()[GID].channelId, 'channel-1');
        assert.deepEqual(
            ctx.scheduled.map(s => s.guildId),
            [GID]
        );
        assert.deepEqual(ctx.caughtUp, [GID]);
        assert.deepEqual(
            ctx.panels.calls.map(c => c.method),
            ['refresh']
        );
    });

    test('quiet still saves and reschedules', async () => {
        const ctx = context();

        await persistGuildConfig(ctx, GID, CONFIG, { quiet: true });

        assert.equal(ctx.guildConfigs.dump()[GID].channelId, 'channel-1', 'the write is not what quiet drops');
        assert.deepEqual(
            ctx.scheduled.map(s => s.guildId),
            [GID],
            'nor the reschedule'
        );
    });

    test('but talks to Discord not at all', async () => {
        const ctx = context();

        await persistGuildConfig(ctx, GID, CONFIG, { quiet: true });

        assert.deepEqual(ctx.caughtUp, [], 'no form posted');
        assert.deepEqual(ctx.panels.calls, [], 'no panel edited');
    });

    // The save has already happened by then, so the setting must survive it.
    test('a panel that cannot be refreshed does not lose the save', async () => {
        const ctx = context();
        ctx.panels.refresh = async () => {
            throw new Error('message gone');
        };

        await assert.rejects(() => persistGuildConfig(ctx, GID, CONFIG));
        assert.equal(ctx.guildConfigs.dump()[GID].channelId, 'channel-1');
    });

    // A failed catch-up is reported and stepped over: it is a nicety, and the
    // config change the admin actually asked for still has to land.
    test('a failing catch-up does not stop the panel refresh', async () => {
        const ctx = context();
        ctx.scheduler.catchUpPrompts = async () => {
            throw new Error('channel gone');
        };

        await persistGuildConfig(ctx, GID, CONFIG);

        assert.deepEqual(
            ctx.panels.calls.map(c => c.method),
            ['refresh']
        );
    });
});
