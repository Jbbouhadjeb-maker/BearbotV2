// What the catalog turns into. The golden snapshot freezes every seeded row so a
// change to the YAML, or to the expander, shows up as a reviewable diff rather
// than as a server quietly getting a different schedule.
//
// Regenerate after an intentional change with: UPDATE_GOLDEN=1 npm run test:unit
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { buildCatalog, serialise, JSON_PATH } = require('../../scripts/build-catalog');
const {
    awaitingSetup,
    awaitingVote,
    expandPreset,
    expandSeedSet,
    findPreset,
    seededPresets
} = require('../../src/domain/catalog');
const { firesInRange } = require('../../src/domain/schedule');

const GOLDEN_FILE = path.join(__dirname, '..', 'fixtures', 'catalog-golden.json');

// Ids are random per call, so the snapshot keys on what is stable.
const stable = ({ id: _id, groupId: _groupId, ...rest }) => rest;

function snapshot() {
    const out = {};
    for (const preset of seededPresets()) {
        out[preset.key] = expandPreset(preset, { groupId: 'g' }).map(stable);
    }
    return out;
}

describe('catalog', () => {
    test('the committed JSON matches the YAML it is built from', () => {
        assert.equal(
            fs.readFileSync(JSON_PATH, 'utf8'),
            serialise(buildCatalog()),
            'run `npm run catalog:build` — docs/events-catalog.yaml has changed'
        );
    });

    test('every entry declares a tier, so nothing is seeded by accident', () => {
        for (const ev of buildCatalog().events) {
            assert.ok(['core', 'optional'].includes(ev.tier), `${ev.key} has tier ${ev.tier}`);
        }
    });

    test('only core + confirmed entries are seeded', () => {
        for (const preset of seededPresets()) {
            assert.equal(preset.tier, 'core', preset.key);
            assert.equal(preset.confidence, 'confirmed', preset.key);
        }
        // Personal events are one player's business; they are never pushed at a server.
        assert.ok(!seededPresets().some(p => p.category === 'personal'));
    });

    test('expansion matches the golden snapshot', () => {
        const actual = snapshot();
        if (process.env.UPDATE_GOLDEN) {
            fs.writeFileSync(GOLDEN_FILE, JSON.stringify(actual, null, 2) + '\n');
        }
        assert.deepEqual(actual, JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8')));
    });

    describe('what arrives dormant', () => {
        // The whole promise of seeding: a server gets the events without getting
        // a single message at a time nobody chose.
        test('no MOMENT is enabled unless its time is confirmed', () => {
            for (const ev of expandSeedSet()) {
                if (ev.enabled && ev.notify === 'reminder') assert.equal(ev.timeConfirmed, true, ev.name);
            }
        });

        test('a game-fixed time arrives live', () => {
            // King's Castle is Saturday 12:00 UTC by the game's own clock.
            const [row] = expandPreset(findPreset('kings_castle'));
            assert.equal(row.time, '12:00');
            assert.equal(row.timeConfirmed, true);
            assert.equal(row.enabled, true);
        });

        // A window has no hour to confirm, so it is never waiting on anybody and
        // arrives switched on. It reaches people through the digest.
        test('a window arrives live, and owes nobody a time', () => {
            const vote = expandPreset(findPreset('swordland_showdown')).find(r => r.phaseKey === 'vote');
            assert.equal(vote.notify, 'digest');
            assert.equal(vote.timeConfirmed, true);
            assert.equal(vote.enabled, true);
        });

        test('a time nobody has voted on yet records where it will come from', () => {
            const battle = expandPreset(findPreset('swordland_showdown')).find(r => r.phaseKey === 'battle_legion_1');
            assert.equal(battle.timeSource, 'legion_1_time');
            assert.equal(battle.enabled, false);
        });

        // Registration is the task where forgetting costs the whole alliance its
        // rewards, so leaders get a ping at the start of the day rather than a
        // line in a summary they may scroll past.
        test('a leader task with a hard deadline is a reminder, at 00:00', () => {
            const reg = expandPreset(findPreset('sanctuary_battle')).find(r => r.phaseKey === 'registration_1');
            assert.equal(reg.notify, 'reminder');
            assert.equal(reg.audience, 'leaders');
            assert.equal(reg.time, '00:00');
            assert.equal(reg.enabled, true);
        });

        test('a form is on from the start, because it has to ask its question', () => {
            const prompt = expandPreset(findPreset('swordland_showdown')).find(r => r.notify === 'prompt');
            assert.equal(prompt.time, '00:00');
            assert.equal(prompt.leadOverride, 0, 'a lead would push it into the previous day');
            assert.equal(prompt.enabled, true);
            assert.deepEqual(prompt.collects, ['legion_1_time', 'legion_2_time']);
        });

        // The headline claim of this PR, as an assertion.
        test('a whole seeded server asks exactly four questions', () => {
            const asked = expandSeedSet().filter(awaitingSetup);
            // Viking's two hunts run at different hours, so each needs its own.
            assert.deepEqual(
                asked.map(ev => ev.timeSource),
                ['bear_1_time', 'bear_2_time', 'viking_1_time', 'viking_2_time']
            );
        });

        test('battles whose time changes each week wait on a vote, not on the admin', () => {
            const waiting = expandSeedSet().filter(awaitingVote);
            assert.deepEqual(
                waiting.map(ev => ev.phaseKey),
                [
                    'battle_legion_1',
                    'battle_legion_2',
                    'battle_legion_1',
                    'battle_legion_2',
                    ...Array.from({ length: 8 }, (_, i) => `battle_${i + 1}`),
                    'rewards'
                ],
                'both legions for Swordland and Tri-Alliance, every Sanctuary battle row, and the reward window'
            );
            // Nothing can be asked yet, so they must not appear as admin to-dos.
            assert.ok(!waiting.some(awaitingSetup));
        });
    });

    // Not "the rows say enabled: false" but "the scheduler produces nothing from
    // them" — the property a freshly seeded server actually depends on.
    describe('a seeded server stays quiet', () => {
        const config = { startDate: '2026-09-01', cycleAnchorDate: '2026-09-07' };
        const from = new Date('2026-09-07T00:00:00Z');
        const to = new Date('2026-10-07T00:00:00Z'); // a full four-week rotation

        test('no dormant phase fires, across a whole rotation', () => {
            for (const ev of expandSeedSet().filter(e => !e.enabled)) {
                assert.deepEqual(firesInRange(ev, config, from, to), [], `${ev.name} fired while dormant`);
            }
        });

        test('the game-timed phases do fire, so the silence is not vacuous', () => {
            const live = expandSeedSet().filter(e => e.enabled && e.notify === 'reminder');
            assert.equal(live.length, 6, 'the game-timed phases plus the leader tasks at 00:00');
            for (const ev of live) {
                assert.ok(firesInRange(ev, config, from, to).length > 0, `${ev.name} never fired`);
            }
        });

        // A window is enabled, but enabled does not mean it has an instant. If
        // one ever produced a fire it would be sent at the placeholder time.
        test('no window fires on its own, however enabled it is', () => {
            for (const ev of expandSeedSet().filter(e => e.notify === 'digest')) {
                assert.equal(ev.enabled, true, `${ev.name} should be on`);
                assert.deepEqual(firesInRange(ev, config, from, to), [], `${ev.name} fired a timed reminder`);
            }
        });

        test('giving a MOMENT a time is what makes it fire', () => {
            const battle = expandPreset(findPreset('swordland_showdown')).find(r => r.phaseKey === 'battle_legion_1');
            assert.deepEqual(firesInRange(battle, config, from, to), []);

            battle.time = '19:00';
            battle.timeConfirmed = true;
            battle.enabled = true;
            assert.ok(firesInRange(battle, config, from, to).length > 0);
        });

        // Switching a window on by hand must not turn it into a timed reminder:
        // `notify` decides how it is delivered, not `enabled`.
        test('a window cannot be made to fire by enabling or timing it', () => {
            const vote = expandPreset(findPreset('swordland_showdown'))[0];
            Object.assign(vote, { time: '19:00', timeConfirmed: true, enabled: true });
            assert.deepEqual(firesInRange(vote, config, from, to), []);
        });
    });

    describe('placement', () => {
        // Reported from a live server on a Friday: the Championship had `repeat_days:
        // 5` on its leader phase and `end_day: sunday`, so it put a leader reminder
        // in the officer summary on the Saturday and Sunday AFTER the event had
        // finished. A `repeat_days` that overruns is invisible until someone who
        // plays it notices the extra days, which is why this is pinned.
        test('a multi-day phase stops when its event does', () => {
            const preset = findPreset('alliance_championship');
            const rows = expandPreset(preset);

            assert.equal(preset.end_day, 'friday', 'Monday to Friday, not Sunday');

            const spans = rows.map(r => [r.phaseKey, r.days[0], r.repeatDays ?? 1]);
            assert.deepEqual(spans, [
                ['registration', 1, 2], // Monday + Tuesday
                ['leader_operation', 3, 3] // Wednesday + Thursday + Friday
            ]);

            // The property that actually matters: the last day a phase covers is
            // the day the event ends on, counted the way the scheduler counts it.
            const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
            const lastCovered = Math.max(...spans.map(([, day, repeat]) => day + repeat - 1));
            assert.equal(WEEKDAYS[lastCovered % 7], preset.end_day, 'nothing runs past end_day');
        });

        test('day_offset counts from the event start day', () => {
            // Sanctuary runs Wednesday to Friday: registration Wed and Thu, the
            // battle-time form on Thu — a day AHEAD of the battle, so Friday's
            // first summary already knows the time — then the battle and its
            // reward window both on Friday.
            // Eight battle rows exist because the game allows up to eight; all of
            // them, and the reward window, land on the Friday.
            const days = expandPreset(findPreset('sanctuary_battle')).map(r => r.days[0]);
            assert.deepEqual(days, [3, 4, 4, ...Array(8).fill(5), 5]);
        });

        // The reward window opens 30 minutes after the LAST battle of the day, and
        // how many there are is decided week to week — so it has neither an hour of
        // its own nor a single answer to follow.
        test('a phase can be timed after the last of a list of answers', () => {
            const { timedAfter } = require('../../src/domain/catalog');
            const rewards = expandPreset(findPreset('sanctuary_battle')).find(r => r.phaseKey === 'rewards');

            assert.equal(rewards.timeSource, null, 'no single input times it');
            assert.equal(rewards.timeOffset, 30);
            assert.equal(rewards.enabled, false, 'dormant until the battle times are known');
            assert.equal(
                timedAfter('sanctuary_battle', 'rewards').length,
                8,
                'it watches every battle the game allows, and follows whichever is last'
            );
        });

        // The fault this guards against: a form asking for a time on the day the
        // event happens leaves no margin, and the 01:00 summary cannot carry it.
        test('a form lands a day before what it times', () => {
            const rows = expandPreset(findPreset('sanctuary_battle'));
            const form = rows.find(r => r.notify === 'prompt');
            const rally = rows.find(r => r.phaseKey === 'battle_1');
            assert.equal(form.days[0], rally.days[0] - 1);
        });

        test('an explicit weekday wins over the offset', () => {
            const battle = expandPreset(findPreset('swordland_showdown')).find(r => r.phaseKey === 'battle_legion_1');
            assert.deepEqual(battle.days, [0], 'Sunday, as the catalog says, not Monday + offset');
        });

        // Viking used to be one phase on both days sharing one time. The two hunts
        // run at different hours, so they are two phases on one day each.
        test('each Viking hunt lands on its own day, with its own time', () => {
            const rows = expandPreset(findPreset('vikings_vengeance'));
            const hunts = rows.filter(r => r.phaseKey.startsWith('hunt'));

            assert.deepEqual(
                hunts.map(h => [h.days, h.timeSource]),
                [
                    [[2], 'viking_1_time'],
                    [[4], 'viking_2_time']
                ],
                'Tuesday then Thursday — not Wednesday, and not one shared hour'
            );
        });

        // Viking's time is the alliance's own, but it is the only rotation-week
        // event like that — so it is asked on its own week by a form, as every other
        // week-restricted event is, rather than at setup for a week away.
        test('Viking asks for its time on the Monday of its own week', () => {
            const form = expandPreset(findPreset('vikings_vengeance')).find(r => r.notify === 'prompt');

            assert.deepEqual(form.days, [1], 'Monday — a Sunday form would fall in the previous rotation week');
            assert.deepEqual(form.collects, ['viking_1_time', 'viking_2_time'], 'both hunts in one form');
            assert.deepEqual(form.cycleWeeks, [2, 4], 'and only in the weeks Viking runs');
            assert.equal(form.audience, 'leaders');
        });

        test('rotation weeks carry from the preset onto every phase', () => {
            for (const row of expandPreset(findPreset('swordland_showdown'))) {
                assert.deepEqual(row.cycleWeeks, [1, 3], row.phaseKey);
            }
        });

        test('an interval event carries its spacing and no weekdays', () => {
            for (const row of expandPreset(findPreset('bear_trap'))) {
                assert.equal(row.type, 'interval');
                assert.equal(row.intervalHours, 48);
                assert.deepEqual(row.days, []);
            }
        });

        test('leader phases are marked as such', () => {
            const rows = expandPreset(findPreset('sanctuary_battle'));
            assert.deepEqual(
                rows.map(r => r.audience),
                ['leaders', 'leaders', 'leaders', ...Array(8).fill(null), 'leaders'],
                'registration, the time form and rewards are officer work; every battle is everyone'
            );
        });
    });

    describe('the seed set', () => {
        test('names a single-phase event without a redundant suffix', () => {
            assert.equal(expandPreset(findPreset('kings_castle'))[0].name, "King's Castle");
        });

        test('names a multi-phase event so the phase is clear on its own', () => {
            const [vote] = expandPreset(findPreset('swordland_showdown'));
            assert.equal(vote.name, 'Swordland Showdown — Voting');
        });

        test('skips presets a guild already has, so adding twice is safe', () => {
            const first = expandSeedSet();
            assert.ok(first.length > 0);
            assert.deepEqual(expandSeedSet(first), [], 'nothing left to add');
        });

        test('tops up only what is missing', () => {
            const withoutBear = expandSeedSet().filter(ev => ev.presetKey !== 'bear_trap');
            const added = expandSeedSet(withoutBear);
            assert.deepEqual([...new Set(added.map(ev => ev.presetKey))], ['bear_trap']);
        });

        test('phases of one preset share a group id, and presets do not', () => {
            const rows = expandSeedSet();
            const groups = new Map();
            for (const row of rows) {
                const seen = groups.get(row.presetKey);
                if (seen) assert.equal(row.groupId, seen, row.presetKey);
                else groups.set(row.presetKey, row.groupId);
            }
            assert.equal(new Set(rows.map(r => r.groupId)).size, groups.size, 'one group per preset');
        });
    });
});
