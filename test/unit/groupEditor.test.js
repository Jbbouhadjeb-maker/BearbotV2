// The screen behind "✏️ Edit Event" for a catalog event. Its job is to make clear
// which phases want something from the admin — and, just as much, which do not.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildGroupEditor } = require('../../src/discord/ui/eventEditor');
const { expandSeedSet } = require('../../src/domain/catalog');
const { groupEvents } = require('../../src/domain/eventGroups');

const editorFor = (key, mutate = () => {}) => {
    const rows = expandSeedSet().filter(ev => ev.presetKey === key);
    rows.forEach(mutate);
    return buildGroupEditor(groupEvents(rows)[0]);
};

// Phase buttons only — the last row is Enable/Disable and Delete.
const buttons = payload =>
    payload.components
        .slice(0, -1)
        .flatMap(row => row.toJSON().components.map(c => ({ label: c.label, emoji: c.emoji?.name, style: c.style })));

const PRIMARY = 1;

describe('the group editor', () => {
    test('every phase of every seeded event is separately identifiable', () => {
        for (const group of groupEvents(expandSeedSet())) {
            const labels = buttons(buildGroupEditor(group)).map(b => b.label);
            assert.equal(labels.length, group.rows.length);
            assert.equal(
                new Set(labels).size,
                labels.length,
                `${group.name} has two buttons reading the same thing: ${labels.join(', ')}`
            );
        }
    });

    // The bug that prompted all of this: two battles, both labelled "Battle".
    test('the two legion battles are told apart', () => {
        const labels = buttons(editorFor('swordland_showdown')).map(b => b.label);
        assert.ok(labels.includes('Battle — Legion 1'));
        assert.ok(labels.includes('Battle — Legion 2'));
    });

    describe('what the markers say', () => {
        test('a time the alliance owes is the only thing highlighted', () => {
            const marks = buttons(editorFor('bear_trap'));
            assert.deepEqual(
                marks.map(b => b.emoji),
                ['⏰', '⏰']
            );
            assert.ok(
                marks.every(b => b.style === PRIMARY),
                'a job looks like a job'
            );
        });

        // Swordland asks the admin for nothing, so nothing in it should look like
        // a to-do. Marking these ⏰ invited someone to invent times a vote decides.
        test('a vote-timed battle is marked apart, and not as a job', () => {
            const marks = buttons(editorFor('swordland_showdown'));
            const battles = marks.filter(b => b.label.startsWith('Battle'));

            assert.equal(battles.length, 2);
            assert.ok(battles.every(b => b.emoji === '🗳️'));
            assert.ok(
                marks.every(b => b.style !== PRIMARY),
                'nothing here is the admin’s job'
            );
        });

        test('a window says it lives in the digest', () => {
            const voting = buttons(editorFor('swordland_showdown')).find(b => b.label === 'Voting');
            assert.equal(voting.emoji, '📅');
        });

        test('a game-timed phase is simply ready', () => {
            assert.ok(buttons(editorFor('kvk_battle_phase')).every(b => b.emoji === '✅'));
        });

        test('a phase switched off by hand shows it', () => {
            const marks = buttons(
                editorFor('sanctuary_battle', ev => {
                    if (ev.phaseKey === 'registration_1') ev.enabled = false;
                })
            );
            assert.equal(marks.find(b => b.label === 'Registration day 1').emoji, '⏸️');
        });
    });

    describe('ordering', () => {
        test('what is owed comes first', () => {
            const marks = buttons(
                editorFor('bear_trap', ev => {
                    if (ev.phaseKey === 'bear_1') Object.assign(ev, { timeConfirmed: true, enabled: true });
                })
            );
            assert.deepEqual(
                marks.map(b => [b.emoji, b.label]),
                [
                    ['⏰', 'Bear Trap 2'],
                    ['✅', 'Bear Trap 1']
                ],
                'the one still waiting leads, the settled one falls behind'
            );
        });

        test('windows sink below the phases with times', () => {
            const marks = buttons(editorFor('swordland_showdown'));
            assert.ok(
                marks.findIndex(b => b.emoji === '📅') > marks.findIndex(b => b.emoji === '🗳️'),
                'the digest windows sit below the battles still awaiting a time'
            );
        });
    });

    describe('the caption', () => {
        test('names each state present, and nothing else', () => {
            const { content } = editorFor('swordland_showdown');
            assert.match(content, /🗳️ 2 times set by the vote — nothing to do here\./);
            assert.match(content, /📅 2 phases in the daily summary\./);
            assert.doesNotMatch(content, /waiting for a time/);
        });

        test('asks for a time only when one is actually wanted', () => {
            assert.match(editorFor('bear_trap').content, /⏰ 2 phases waiting for a time from you\./);
        });

        // Reads "1 phase", never "1 phases" — and never "1 phase need".
        // Built by answering one of Bear Trap's two, because no seeded event has
        // exactly one outstanding time any more — Viking did until its two hunts
        // got their own hours.
        test('reads correctly for a single phase', () => {
            let first = true;
            const { content } = editorFor('bear_trap', ev => {
                if (first && ev.timeSource) {
                    Object.assign(ev, { time: '20:00', timeConfirmed: true, enabled: true });
                    first = false;
                }
            });
            assert.match(content, /⏰ 1 phase waiting for a time from you\./);
            assert.doesNotMatch(content, /1 times|1 phases/);
        });

        test('an event with nothing outstanding says nothing', () => {
            const { content } = editorFor('kvk_battle_phase');
            assert.equal(content, '🔥 **KvK Battle Phase** — 2 phases');
        });
    });
});
