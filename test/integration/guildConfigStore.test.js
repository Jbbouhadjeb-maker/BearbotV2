const { afterEach, beforeEach, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createGuildConfigStore } = require('../../src/storage/guildConfigStore');

let dir;
let file;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bearbot-config-'));
    file = path.join(dir, 'config.json');
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('guildConfigStore', () => {
    test('missing file loads as empty with a default guild config', () => {
        const store = createGuildConfigStore({ file });
        assert.deepEqual(store.loadAll(), {});
        assert.deepEqual(store.load('g1'), {
            startDate: null,
            channelId: null,
            mentionRole: null,
            timezone: 'UTC',
            events: []
        });
        assert.equal(fs.existsSync(file), false, 'loading must not create the file');
    });

    test('save merges one guild without clobbering others', () => {
        fs.writeFileSync(file, JSON.stringify({ g1: { channelId: 'c1', events: [] } }));
        const store = createGuildConfigStore({ file });
        store.save('g2', { channelId: 'c2', events: [] });
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
            g1: { channelId: 'c1', events: [] },
            g2: { channelId: 'c2', events: [] }
        });
    });

    test('load migrates legacy bear1/bear2/arena configs', () => {
        fs.writeFileSync(
            file,
            JSON.stringify({ g1: { channelId: 'c1', bear1: '12:00', bear2: '21:40', arena: true } })
        );
        const config = createGuildConfigStore({ file }).load('g1');
        assert.deepEqual(
            config.events.map(e => [e.name, e.type, e.time, e.lead]),
            [
                ['Bear Trap 1', 'interval', '12:00', 10],
                ['Bear Trap 2', 'interval', '21:40', 10],
                ['Arena', 'daily', '23:50', 0]
            ]
        );
        assert.equal('bear1' in config, false);
    });

    test('corrupt JSON loads as empty', () => {
        fs.writeFileSync(file, '{oops');
        assert.deepEqual(createGuildConfigStore({ file }).loadAll(), {});
    });

    test('the real fixture round-trips unchanged', () => {
        const fixture = require('../fixtures/legacy-config.json');
        fs.writeFileSync(file, JSON.stringify(fixture));
        const store = createGuildConfigStore({ file });
        for (const guildId of Object.keys(fixture)) store.save(guildId, store.load(guildId));
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), fixture);
    });
});
