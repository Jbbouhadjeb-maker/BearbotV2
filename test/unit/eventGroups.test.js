const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { expandSeedSet } = require('../../src/domain/catalog');
const { countGroups, groupEvents, phaseLabel, phaseState, rowsInGroup } = require('../../src/domain/eventGroups');

const handmade = (id, props = {}) => ({
    id,
    name: id,
    emoji: '📌',
    type: 'daily',
    time: '12:00',
    enabled: true,
    timeConfirmed: true,
    ...props
});

describe('event groups', () => {
    test('a hand-built event is a group of one', () => {
        const [group] = groupEvents([handmade('a')]);
        assert.equal(group.groupId, null);
        assert.equal(group.preset, false);
        assert.equal(group.rows.length, 1);
        assert.equal(group.name, 'a');
    });

    // Two hand-built events are two events even if they look alike; merging them
    // would silently take an admin's second reminder away.
    test('hand-built events never merge with each other', () => {
        assert.equal(countGroups([handmade('a'), handmade('b', { name: 'a' })]), 2);
    });

    test('a preset collapses to one group named from the catalog', () => {
        const rows = expandSeedSet().filter(ev => ev.presetKey === 'swordland_showdown');
        const [group] = groupEvents(rows);

        assert.equal(group.rows.length, 5, 'vote, registration, the time form and two battles');
        assert.equal(group.name, 'Swordland Showdown', 'not the phase name of whichever row came first');
        assert.equal(group.preset, true);
    });

    test('the whole seed set is one group per preset', () => {
        const rows = expandSeedSet();
        assert.equal(rows.length, expandSeedSet().length);
        assert.equal(countGroups(rows), 9);
    });

    test('seeded and hand-built events coexist', () => {
        const rows = [...expandSeedSet(), handmade('mine')];
        const groups = groupEvents(rows);
        assert.equal(groups.length, 10);
        assert.equal(groups.at(-1).name, 'mine', 'a hand-built event keeps its place in the order');
    });

    describe('needsTime', () => {
        test('counts only the phases somebody can actually answer for', () => {
            const rows = expandSeedSet().filter(ev => ev.presetKey === 'bear_trap');
            assert.equal(groupEvents(rows)[0].needsTime, 2);

            rows[0].timeConfirmed = true;
            assert.equal(groupEvents(rows)[0].needsTime, 1, 'confirming one leaves one');
        });

        // Sanctuary mixes both: three leader windows with no hour to ask for, and
        // one real rally whose time is decided each week. Neither is a question
        // for the admin now, so neither may sit in the panel as unfinished setup.
        test('a mixed group asks the admin for nothing', () => {
            const rows = expandSeedSet().filter(ev => ev.presetKey === 'sanctuary_battle');
            const [group] = groupEvents(rows);
            assert.equal(group.needsTime, 0, 'nothing an admin can answer');
            // One, not nine: eight battle rows exist for the most the game allows,
            // and until leaders say how many this week is running the form is one
            // unanswered question.
            assert.equal(group.awaitingVote, 1, 'one open question, whatever the rows');
            assert.equal(group.digestOnly, false, 'it is not purely a digest event');
        });

        test('a purely window group is marked as such', () => {
            const rows = expandSeedSet().filter(ev => ev.presetKey === 'alliance_championship');
            const [group] = groupEvents(rows);
            assert.equal(group.needsTime, 0);
            assert.equal(group.awaitingVote, 0);
            assert.equal(group.digestOnly, true);
        });

        // The legion times come from a vote that has not happened, so they are
        // counted apart from the ones an admin could answer now.
        test('vote-timed phases are counted separately from setup questions', () => {
            const rows = expandSeedSet().filter(ev => ev.presetKey === 'swordland_showdown');
            const [group] = groupEvents(rows);
            assert.equal(group.needsTime, 0, 'nothing to ask the admin');
            assert.equal(group.awaitingVote, 2, 'both legion battles');
        });

        test('is zero for a group the game times itself', () => {
            const rows = expandSeedSet().filter(ev => ev.presetKey === 'kvk_battle_phase');
            assert.equal(groupEvents(rows)[0].needsTime, 0);
            assert.equal(groupEvents(rows)[0].enabled, true);
        });
    });

    test('a group counts as enabled if any phase is', () => {
        const rows = expandSeedSet().filter(ev => ev.presetKey === 'swordland_showdown');
        for (const ev of rows) ev.enabled = false;
        assert.equal(groupEvents(rows)[0].enabled, false);

        rows[1].enabled = true;
        assert.equal(groupEvents(rows)[0].enabled, true);
    });

    test('rowsInGroup returns every phase, and nothing for no group', () => {
        const rows = expandSeedSet();
        const groupId = rows.find(ev => ev.presetKey === 'bear_trap').groupId;
        assert.equal(rowsInGroup(rows, groupId).length, 2);
        assert.deepEqual(rowsInGroup(rows, null), []);
    });

    describe('phaseLabel', () => {
        test('drops the event name the group header already shows', () => {
            assert.equal(phaseLabel({ name: 'Swordland Showdown — Voting' }), 'Voting');
            assert.equal(phaseLabel({ name: "King's Castle" }), "King's Castle", 'nothing to drop');
        });

        // The regression: keeping only the segment between the first two
        // separators rendered BOTH legion battles as "Battle", which made the
        // editor unreadable without any test noticing.
        test('keeps a separator that belongs to the phase label', () => {
            assert.equal(phaseLabel({ name: 'Swordland Showdown — Battle — Legion 1' }), 'Battle — Legion 1');
            assert.equal(phaseLabel({ name: 'Swordland Showdown — Battle — Legion 2' }), 'Battle — Legion 2');
        });

        test('every seeded phase label is unique within its event', () => {
            for (const group of groupEvents(expandSeedSet())) {
                const labels = group.rows.map(phaseLabel);
                assert.equal(new Set(labels).size, labels.length, `${group.name}: ${labels.join(', ')}`);
            }
        });
    });

    describe('phaseState', () => {
        const of = key => expandSeedSet().find(ev => ev.phaseKey === key);

        test('names what each kind of phase is waiting on', () => {
            assert.equal(phaseState(of('bear_1')), 'setup', 'the alliance supplies this time');
            assert.equal(phaseState(of('battle_legion_1')), 'vote', 'a vote supplies this one');
            assert.equal(phaseState(of('vote')), 'digest', 'a window, named in the summary');
            assert.equal(phaseState(of('battle_window')), 'ready', 'the game times it');
        });

        test('a phase switched off by hand says so', () => {
            assert.equal(phaseState({ ...of('battle_window'), enabled: false }), 'off');
        });

        // A dormant phase is disabled too, but "off" would hide the real reason.
        test('dormant is reported by what it awaits, not as switched off', () => {
            assert.equal(of('bear_1').enabled, false);
            assert.equal(phaseState(of('bear_1')), 'setup');
        });

        test('giving a moment its time moves it to ready', () => {
            const bear = { ...of('bear_1'), time: '20:00', timeConfirmed: true, enabled: true };
            assert.equal(phaseState(bear), 'ready');
        });
    });
});
