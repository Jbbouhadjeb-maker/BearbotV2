const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { expandSeedSet } = require('../../src/domain/catalog');
const { groupEvents } = require('../../src/domain/eventGroups');
const { firesInRange } = require('../../src/domain/schedule');
const { buildPanel } = require('../../src/discord/ui/panel');

const fieldNamed = (panel, name) => panel.embeds[0].toJSON().fields.find(f => f.name.includes(name))?.value;

const base = { events: [], channelId: 'c', mentionRole: null };

describe('config panel', () => {
    describe('the rotation field', () => {
        // Tuesday 15 September 2026; the week began Monday the 14th.
        const now = new Date('2026-09-15T09:00:00Z');

        test('names the days, and when the next week starts', () => {
            const value = fieldNamed(buildPanel({ ...base, cycleAnchorDate: '2026-09-14' }, now), 'Rotation');

            assert.match(value, /Week 1\*\* this week \(Mon 14 – Sun 20 Sep\)/);
            assert.match(value, /week 2 from Monday 21 September/, 'the boundary an admin can check by eye');
        });

        // The point of showing the week: an anchor set weeks ago is otherwise
        // arithmetic the admin has to do themselves to notice it drifted.
        test('counts forward through the four-week rotation', () => {
            for (const [anchor, week] of [
                ['2026-09-14', 1],
                ['2026-09-07', 2],
                ['2026-08-31', 3],
                ['2026-08-24', 4],
                ['2026-08-17', 1] // wraps
            ]) {
                const value = fieldNamed(buildPanel({ ...base, cycleAnchorDate: anchor }, now), 'Rotation');
                assert.match(value, new RegExp(`Week ${week}\\*\\* this week`), anchor);
            }
        });

        test('reads "Not set" with no anchor, so cycle events explain themselves', () => {
            assert.equal(fieldNamed(buildPanel(base, now), 'Rotation'), 'Not set');
        });
    });

    describe('the event list', () => {
        // A server that has finished setup: a channel, a rotation week and a start
        // date. Without those, most of these events cannot fire at all and belong
        // under Blocked instead — which the next describe covers.
        const seeded = {
            ...base,
            events: expandSeedSet(),
            cycleAnchorDate: '2026-09-21',
            startDate: '2026-09-01'
        };

        test('lists one line per event, not per phase', () => {
            const { description } = buildPanel(seeded).embeds[0].toJSON();
            assert.match(description, /Events \(9\/25\)/, '24 rows, 9 events');
            assert.match(description, /⚔️ \*\*Swordland Showdown\*\* — 5 phases/);
        });

        // Three states, ordered by how much they are anybody's problem: what an
        // admin can answer now, what a vote will answer later, then what is done.
        // A server that thinks it is set up but is silently missing an event is
        // the failure this ordering exists to design out.
        test('puts what needs a time first, and the vote-timed ones after', () => {
            const { description } = buildPanel(seeded).embeds[0].toJSON();
            assert.ok(description.indexOf('⏰ Needs a time') < description.indexOf('🗳️ Timed by the vote'));
            assert.ok(description.indexOf('🗳️ Timed by the vote') < description.indexOf('✅ Ready'));
        });

        // The claim this PR rests on: setup is three answers, from two events.
        test('a configured server asks for exactly four times', () => {
            const groups = groupEvents(expandSeedSet(), seeded);
            assert.equal(
                groups.reduce((n, g) => n + g.needsTime, 0),
                4
            );

            const { description } = buildPanel(seeded).embeds[0].toJSON();
            const asking = description.split('🗳️')[0];
            assert.match(asking, /Bear Trap\*\* — 2 phases, ⏰ \*\*2 need a time\*\*/);
            // Three phases — the two hunts and the form that asks for their hours.
            // The form is not waiting on anybody; both hunts are.
            assert.match(asking, /Vikings Vengeance\*\* — 3 phases, ⏰ \*\*2 need a time\*\*/);
        });

        test('a windows-only event says it is in the digest, and asks nothing', () => {
            const { description } = buildPanel(seeded).embeds[0].toJSON();
            assert.match(description, /Alliance Championship\*\* — 2 phases 📅 in the digest/);
        });

        // None of Sanctuary's times is the admin's job, so it lands under the vote
        // — as ONE open question, though it carries a row per battle the game allows.
        test('an event mixing leader tasks and vote-timed moments lands under the vote', () => {
            const { description } = buildPanel(seeded).embeds[0].toJSON();
            assert.match(description, /Sanctuary & Fortress\*\* — 12 phases, 🗳️ 1 set by the vote/);
        });

        test('a game-timed event is listed as ready, with no time prompt', () => {
            const { description } = buildPanel(seeded).embeds[0].toJSON();
            const ready = description.split('✅ Ready')[1];
            assert.match(ready, /KvK Battle Phase\*\* — 2 phases/);
            assert.doesNotMatch(ready, /need a time/);
        });

        test('a hand-built event still shows its full schedule', () => {
            const ev = { id: 'a', name: 'Arena', emoji: '⚔️', type: 'daily', time: '20:00', lead: 5, days: [] };
            const { description } = buildPanel({ ...base, events: [ev] }).embeds[0].toJSON();
            assert.match(description, /⚔️ \*\*Arena\*\* — daily 20:00 UTC, 5m before/);
        });

        test('an empty server is pointed at the standard events', () => {
            const { description } = buildPanel(base).embeds[0].toJSON();
            assert.match(description, /No events yet.*Standard Events/s);
        });

        test('the whole seeded panel fits inside an embed description', () => {
            // Discord rejects a description over 4096 characters outright.
            const { description } = buildPanel(seeded).embeds[0].toJSON();
            assert.ok(description.length <= 4096, `description is ${description.length} chars`);
        });
    });

    test('the rotation button no longer claims to mean week 1', () => {
        const labels = buildPanel(base).components.flatMap(row =>
            row.toJSON().components.map(c => [c.custom_id, c.label])
        );
        assert.deepEqual(
            labels.find(([id]) => id === 'set_cycle'),
            ['set_cycle', 'Rotation Week']
        );
    });
});

describe('when the bot cannot post where it was told to', () => {
    const cantPost = [{ label: 'Officer channel', channelId: 'c2', gone: false, missing: ['Send Messages'] }];

    test('marks the field that is at fault, and only that one', () => {
        const panel = buildPanel({ ...base, leaderChannelId: 'c2' }, undefined, cantPost);
        const names = panel.embeds[0].toJSON().fields.map(f => f.name);

        assert.ok(names.some(n => n.startsWith('🎖️ Officers') && n.includes('⚠️')));
        assert.ok(!names.find(n => n.startsWith('📢 Channel')).includes('⚠️'));
    });

    test('says what is missing, rather than only that something is', () => {
        const { description } = buildPanel({ ...base, leaderChannelId: 'c2' }, undefined, cantPost).embeds[0].toJSON();
        assert.match(description, /I cannot post in <#c2>\. Missing: Send Messages\./);
    });

    test('explains a mention that would reach nobody', () => {
        const silent = [{ label: 'Leaders role', roleId: 'r2', silentMention: true, missing: [] }];
        const { description } = buildPanel(base, undefined, silent).embeds[0].toJSON();
        assert.match(description, /not mentionable, so pings render but notify nobody/);
    });

    // The overwhelmingly common case: nothing wrong, nothing said.
    test('a healthy server sees the panel exactly as before', () => {
        const withIssues = buildPanel(base, undefined, []).embeds[0].toJSON();
        const without = buildPanel(base).embeds[0].toJSON();
        assert.deepEqual(withIssues, without);
    });
});

// The panel used to show King's Castle and the KvK phases under "✅ Ready" on a
// server with no rotation week — where they fire zero times, ever. Telling
// someone an event works when it provably cannot is the one thing this screen
// must not do.
describe('a server that has not finished setup', () => {
    const fresh = { events: expandSeedSet(), channelId: null, mentionRole: null };
    const descriptionOf = config => buildPanel(config).embeds[0].toJSON().description;

    test('a missing channel is said once, not against every event', () => {
        const description = descriptionOf(fresh);
        assert.match(description, /No channel set.*nothing is sent at all/);
        assert.equal(description.match(/No channel set/g).length, 1);
    });

    test('cycle events are blocked on the rotation week, not called ready', () => {
        const description = descriptionOf(fresh);
        const blocked = description.split('⚠️ Blocked — needs the rotation week')[1].split('\n\n')[0];

        for (const name of ["King's Castle", 'KvK Battle Phase', 'KvK Castle Battle', 'Swordland Showdown']) {
            assert.match(blocked, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), name);
        }
        assert.doesNotMatch(description.split('✅ Ready')[1] ?? '', /King's Castle/);
    });

    test('an interval event is blocked on the start date', () => {
        assert.match(
            descriptionOf(fresh).split('⚠️ Blocked — needs the start date')[1],
            /Bear Trap/,
            'Bear Trap needs an anchor before it can fire, whatever times it has'
        );
    });

    test('it says these cannot fire, rather than leaving it implied', () => {
        assert.match(descriptionOf(fresh), /cannot fire until the rotation week is set/);
    });

    // The claim behind all of this, asserted rather than described.
    test('the panel and the scheduler agree about what can fire', () => {
        const config = { ...fresh, channelId: 'c' };
        const from = new Date('2026-09-01T00:00:00Z');
        const to = new Date('2026-12-01T00:00:00Z');

        for (const group of groupEvents(config.events, config)) {
            if (!group.blockedBy) continue;
            for (const ev of group.rows) {
                assert.deepEqual(
                    firesInRange(ev, config, from, to),
                    [],
                    `${ev.name} is shown as blocked but the scheduler would fire it`
                );
            }
        }
    });

    test('setting the rotation week moves them to ready', () => {
        const configured = { ...fresh, channelId: 'c', cycleAnchorDate: '2026-09-21' };
        const description = descriptionOf(configured);

        assert.doesNotMatch(description, /Blocked — needs the rotation week/);
        assert.match(description.split('✅ Ready')[1], /King's Castle/);
    });
});

// A server that was using the bot before the Kingshot catalog existed keeps its own
// reminders: seeding runs only when the bot JOINS, and only on a server with no
// events. So the catalog is an offer — and the panel is the only place it is made,
// because the upgrade's promise is that it sends them nothing they did not ask for.
describe('offering the standard events to a server that has not got them', () => {
    const now = new Date('2026-09-15T09:00:00Z');
    const handBuilt = {
        id: 'ev-1',
        name: 'Our Bear Trap',
        emoji: '🐻',
        type: 'daily',
        time: '12:00',
        lead: 10,
        days: [],
        enabled: true
    };
    const description = config => buildPanel(config, now).embeds[0].toJSON().description;

    test('names the button an admin has to press, and what it would not touch', () => {
        const text = description({ ...base, events: [handBuilt] });

        assert.match(text, /Standard Events/, 'the control, not just the idea');
        assert.match(text, /Your own events stay as they are/, 'the reassurance is the point');
        assert.match(text, /Our Bear Trap/, 'and their own event is still listed');
    });

    // Self-clearing: no stored marker, nothing to reset, and nobody who has already
    // decided is asked twice.
    test('and is gone once they have them', () => {
        const text = description({ ...base, events: [handBuilt, ...expandSeedSet()] });

        assert.doesNotMatch(text, /Not using the Kingshot event list/);
    });

    test('so a server seeded on join never sees it', () => {
        assert.doesNotMatch(description({ ...base, events: expandSeedSet() }), /Not using the Kingshot/);
    });

    // A problem the bot cannot act on must stay the last thing read: an offer is
    // optional, a broken channel is not.
    test('and never pushes a warning off the bottom', () => {
        const text = description({ ...base, events: [handBuilt], channelId: null });
        const offer = text.indexOf('Not using the Kingshot');

        assert.ok(offer >= 0, 'the offer is there');
        assert.ok(text.indexOf('Our Bear Trap') < offer, 'below the event list it describes');
    });
});
