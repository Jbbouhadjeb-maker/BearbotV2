#!/usr/bin/env node
// Converts the hand-edited event catalog into the JSON the bot reads at runtime.
//
// The YAML is the source: its comments, `notes` and `confidence` markers are the
// point of it, and none of that survives a round trip. The JSON exists so the
// runtime needs no YAML parser — js-yaml is a devDependency and never ships.
//
//   npm run catalog:build
//
// A test regenerates this in memory and compares, so the two cannot drift.

const fs = require('fs');
const path = require('path');

const yaml = require('js-yaml');

const { MAX_SANCTUARY_BATTLES } = require('../src/config/constants');

const YAML_PATH = path.join(__dirname, '..', 'docs', 'events-catalog.yaml');
const JSON_PATH = path.join(__dirname, '..', 'src', 'data', 'catalog.json');

// Two phases of the same event landing on the same weekday. Resolved through the
// expander's own placement rules rather than a second copy of them, so a change
// to how days are worked out cannot leave this check believing something else.
function sameDay(preset, a, b) {
    const { phaseDays } = require('../src/domain/catalog');
    const [dayA] = phaseDays(preset, a);
    const [dayB] = phaseDays(preset, b);
    return dayA !== undefined && dayA === dayB;
}

const TIERS = ['core', 'optional'];
const CONFIDENCES = ['confirmed', 'uncertain'];
const NOTIFY = ['reminder', 'digest', 'prompt'];

// Rejects a catalog that would seed something nobody decided to seed, or that
// names a phase the expander could not place. Better to fail the build than to
// ship a preset that quietly does nothing.
function validate(catalog) {
    const errors = [];
    const seen = new Set();

    for (const [i, ev] of (catalog.events || []).entries()) {
        const where = ev.key || `entry ${i + 1}`;

        if (!ev.key) errors.push(`${where}: missing \`key\``);
        else if (seen.has(ev.key)) errors.push(`${where}: duplicate key`);
        seen.add(ev.key);

        if (!ev.name) errors.push(`${where}: missing \`name\``);
        if (!TIERS.includes(ev.tier)) errors.push(`${where}: \`tier\` must be ${TIERS.join(' or ')}`);
        if (!CONFIDENCES.includes(ev.confidence)) {
            errors.push(`${where}: \`confidence\` must be ${CONFIDENCES.join(' or ')}`);
        }

        // A seeded entry reaches every server, so it is held to a higher bar.
        if (ev.tier === 'core' && ev.confidence === 'confirmed' && !(ev.phases || []).length) {
            errors.push(`${where}: seeded (core + confirmed) but has no phases`);
        }

        for (const phase of ev.phases || []) {
            if (!phase.key) errors.push(`${where}: a phase is missing \`key\``);

            // A phase must be placeable on a day. Time is optional — a phase with
            // none is one only the alliance can time, which is the whole reason
            // seeded events arrive dormant.
            const placed = phase.day_offset !== undefined || phase.day || (phase.days || []).length;
            if (!placed) errors.push(`${where}/${phase.key}: needs \`day_offset\`, \`day\` or \`days\``);

            if (!NOTIFY.includes(phase.notify)) {
                errors.push(`${where}/${phase.key}: \`notify\` must be ${NOTIFY.join(' or ')}`);
            }

            // A timed reminder with no time to send at would never fire, and the
            // admin would have no way to tell why. `time_after` counts: it is
            // worked out from the list it follows when leaders answer the form.
            if (phase.notify === 'reminder' && !phase.time_from && !phase.time && !phase.time_after) {
                errors.push(
                    `${where}/${phase.key}: notify: reminder needs \`time\`, \`time_from\` or \`time_after_last\``
                );
            }

            if (phase.notify === 'prompt') {
                // A form that collects nothing would post, be filled in, and
                // change nothing.
                if (!(phase.collects || []).length) {
                    errors.push(`${where}/${phase.key}: notify: prompt needs \`collects\``);
                }
                if (!phase.time) errors.push(`${where}/${phase.key}: notify: prompt needs a \`time\` to post at`);

                const inputKeys = new Set((ev.inputs || []).map(i => i.key));
                for (const key of phase.collects || []) {
                    if (!inputKeys.has(key)) errors.push(`${where}/${phase.key}: collects unknown input \`${key}\``);
                }

                // A form must land before the day of what it times. Asking on the
                // day leaves no margin: the first summary goes out at 01:00 and
                // has to already know the answer, and leaders would be answering
                // hours before the event rather than the evening before.
                for (const dep of (ev.phases || []).filter(p => (phase.collects || []).includes(p.time_from))) {
                    if (sameDay(ev, phase, dep)) {
                        errors.push(
                            `${where}/${phase.key}: asks for a time on the same day as \`${dep.key}\`, ` +
                                'which leaves no margin — move the prompt a day earlier'
                        );
                    }
                }
            }
        }

        // A `time_list` is checked on the YAML as written, before expansion turns
        // it into numbered keys — by which point a bad `max` has already been
        // multiplied. `validate` runs after expansion, so these look at what the
        // expansion left behind: `of` marks a generated input, `time_after` a
        // generated summary phase.
        const generated = (ev.inputs || []).filter(i => i.of);
        if (generated.length) {
            const perList = new Map();
            for (const input of generated) perList.set(input.of, (perList.get(input.of) ?? 0) + 1);

            for (const [key, count] of perList) {
                if (count > MAX_SANCTUARY_BATTLES) {
                    errors.push(
                        `${where}: input \`${key}\` has max ${count}, over the ${MAX_SANCTUARY_BATTLES} a group can render`
                    );
                }
                if (count < 2)
                    errors.push(`${where}: input \`${key}\` is a time_list with max ${count} — use \`time\``);
            }
        }

        for (const phase of ev.phases || []) {
            // `time_after_last` must have named a real list, or the expansion left
            // it in place and the phase would never get a time at all.
            if (phase.time_after_last) {
                errors.push(
                    `${where}/${phase.key}: \`time_after_last\` names \`${phase.time_after_last}\`, ` +
                        'which is not a `time_list` input on this event'
                );
            }
            // A summary phase is timed by code, not by one input, so it must not
            // also claim a `time_from` — two sources would disagree.
            if (phase.time_after && phase.time_from) {
                errors.push(`${where}/${phase.key}: has both \`time_after_last\` and \`time_from\``);
            }
        }

        // No input may be asked for twice or asked for and ignored.
        //
        // A per-occurrence input must have a prompt: a vote decides it, so there is
        // nowhere else it could come from. A setup input MAY have one — Viking's
        // does, so its week-restricted time is asked on its own week rather than at
        // setup — but at most one, and only if something uses the answer.
        const collected = (ev.phases || []).flatMap(p => p.collects || []);
        const consumed = new Set((ev.phases || []).map(p => p.time_from).filter(Boolean));

        for (const input of ev.inputs || []) {
            const times = collected.filter(k => k === input.key).length;

            if (times === 0 && input.scope === 'per_occurrence') {
                errors.push(`${where}: input \`${input.key}\` is never collected by a prompt`);
            }
            if (times > 1) errors.push(`${where}: input \`${input.key}\` is collected by ${times} prompts`);
            if (!consumed.has(input.key)) errors.push(`${where}: input \`${input.key}\` is never used by a phase`);
        }
    }

    if (errors.length) {
        throw new Error(`events-catalog.yaml is not valid:\n  - ${errors.join('\n  - ')}`);
    }
    return catalog;
}

// Turns one `time_list` declaration into the explicit inputs and phases the
// runtime reads.
//
// Sanctuary can hold several battles a day and how many depends on registration,
// so its times are a list rather than a value. Writing out eight inputs and eight
// phases by hand invites a mismatched pairing, and the runtime's model is strictly
// one input key ↔ one phase row — so the YAML declares it once and the BUILD does
// the expansion. Everything downstream (`expandPreset`, `inputScope`,
// `inputLabel`, the prompt modal, the golden snapshot) then works unchanged,
// because what it reads is already explicit.
//
// `max` rows are always emitted, dormant. Which of them a given week uses is a
// per-occurrence answer, not a catalog fact.
function expandTimeLists(catalog) {
    for (const ev of catalog.events || []) {
        const lists = (ev.inputs || []).filter(i => i.type === 'time_list');
        if (!lists.length) continue;

        for (const list of lists) {
            const keys = Array.from({ length: list.max }, (_, i) => `${list.key}_${i + 1}`);

            // The one input becomes `max` of them, numbered.
            ev.inputs = ev.inputs.flatMap(input =>
                input !== list
                    ? [input]
                    : keys.map((key, i) => ({
                          ...input,
                          key,
                          type: 'time',
                          label: `${input.label} ${i + 1}`,
                          max: undefined,
                          // What it was expanded from, and which of the list it is.
                          // The runtime needs the index to tell "the first three of
                          // eight" from "any three", which is what bounds a week.
                          of: list.key,
                          index: i + 1
                      }))
            );

            ev.phases = (ev.phases || []).flatMap(phase => {
                // The phase timed BY the list becomes one row per entry.
                if (phase.time_from === list.key) {
                    return keys.map((key, i) => ({
                        ...phase,
                        key: `${phase.key}_${i + 1}`,
                        label: `${phase.label} ${i + 1}`,
                        time_from: key
                    }));
                }
                // The phase timed AFTER the last of them stays single, and learns
                // every key it has to look at.
                if (phase.time_after_last === list.key) {
                    return [{ ...phase, time_after_last: undefined, time_after: keys }];
                }
                // The form collecting the list collects all of them.
                if ((phase.collects || []).includes(list.key)) {
                    return [{ ...phase, collects: phase.collects.flatMap(k => (k === list.key ? keys : [k])) }];
                }
                return [phase];
            });
        }
    }
    return catalog;
}

function buildCatalog(yamlPath = YAML_PATH) {
    // Expanded BEFORE validation, so every generated input and phase is held to
    // the same checks as a hand-written one — including the pairing rules, which
    // are exactly what the expansion could get wrong.
    return validate(expandTimeLists(yaml.load(fs.readFileSync(yamlPath, 'utf8'))));
}

function serialise(catalog) {
    return JSON.stringify(catalog, null, 4) + '\n';
}

if (require.main === module) {
    try {
        const catalog = buildCatalog();
        fs.mkdirSync(path.dirname(JSON_PATH), { recursive: true });
        fs.writeFileSync(JSON_PATH, serialise(catalog));

        const events = catalog.events || [];
        const seeded = events.filter(e => e.tier === 'core' && e.confidence === 'confirmed');
        const phases = seeded.reduce((n, e) => n + (e.phases || []).length, 0);
        console.log(`✅ ${events.length} events → ${path.relative(process.cwd(), JSON_PATH)}`);
        console.log(`   ${seeded.length} seeded (${phases} phase rows), ${events.length - seeded.length} not`);
    } catch (err) {
        console.error(`❌ ${err.message}`);
        process.exit(1);
    }
}

module.exports = { buildCatalog, serialise, validate, JSON_PATH, YAML_PATH };
