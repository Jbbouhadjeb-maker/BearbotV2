// Whether the bot can do what a server told it to — checked when the channel is
// chosen, not when a form fails to post a fortnight later.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits } = require('discord.js');

const { checkRouting, describeIssue, issueFor } = require('../../src/discord/permissions');

const ALL = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];

// A guild stub shaped like the parts of discord.js this actually reads.
function fakeGuild({ channels = {}, roles = {}, botPermissions = [] } = {}) {
    const me = { permissions: { has: flag => botPermissions.includes(flag) } };
    return {
        members: { me },
        channels: {
            cache: {
                get: id => {
                    const spec = channels[id];
                    if (!spec) return undefined;
                    if (spec === 'throws')
                        return {
                            permissionsFor: () => {
                                throw new Error('boom');
                            }
                        };
                    if (spec === 'unknowable') return { permissionsFor: () => null };
                    // A guild-level permission applies in every channel unless an
                    // overwrite removes it, so it is merged in here.
                    const effective = [...spec, ...botPermissions];
                    return { permissionsFor: () => ({ has: flag => effective.includes(flag) }) };
                }
            }
        },
        roles: { cache: { get: id => (id in roles ? { mentionable: roles[id] } : undefined) } }
    };
}

const CONFIG = { channelId: 'c1', leaderChannelId: 'c2', mentionRole: 'r1', leaderRole: 'r2' };
const healthy = () => fakeGuild({ channels: { c1: ALL, c2: ALL }, roles: { r1: true, r2: true } });

describe('checkRouting', () => {
    test('a correctly set-up server reports nothing', () => {
        assert.deepEqual(checkRouting(healthy(), CONFIG), []);
    });

    test('only checks what has actually been configured', () => {
        assert.deepEqual(checkRouting(healthy(), {}), [], 'nothing set, nothing to complain about');
    });

    describe('channels', () => {
        for (const [flag, name] of [
            [PermissionFlagsBits.ViewChannel, 'View Channel'],
            [PermissionFlagsBits.SendMessages, 'Send Messages'],
            [PermissionFlagsBits.EmbedLinks, 'Embed Links']
        ]) {
            test(`reports a missing ${name}`, () => {
                const guild = fakeGuild({
                    channels: { c1: ALL, c2: ALL.filter(f => f !== flag) },
                    roles: { r1: true, r2: true }
                });
                const [issue] = checkRouting(guild, CONFIG);
                assert.equal(issue.label, 'Officer channel');
                assert.deepEqual(issue.missing, [name]);
            });
        }

        test('names every missing permission at once', () => {
            const guild = fakeGuild({ channels: { c1: ALL, c2: [] }, roles: { r1: true, r2: true } });
            assert.deepEqual(checkRouting(guild, CONFIG)[0].missing, ['View Channel', 'Send Messages', 'Embed Links']);
        });

        test('reports a channel that has been deleted', () => {
            const guild = fakeGuild({ channels: { c1: ALL }, roles: { r1: true, r2: true } });
            const [issue] = checkRouting(guild, CONFIG);
            assert.equal(issue.gone, true);
            assert.match(describeIssue(issue), /no longer exists/);
        });

        test('says nothing when permissions are unknowable', () => {
            const guild = fakeGuild({ channels: { c1: ALL, c2: 'unknowable' }, roles: { r1: true, r2: true } });
            assert.deepEqual(checkRouting(guild, CONFIG), [], 'a guess would be worse than silence');
        });
    });

    // Nothing fails here: the message sends, renders a blue mention, and pings
    // nobody. Which is exactly why it has to be reported.
    describe('a mention that reaches nobody', () => {
        test('reports a role that is not mentionable', () => {
            const guild = fakeGuild({ channels: { c1: ALL, c2: ALL }, roles: { r1: true, r2: false } });
            const [issue] = checkRouting(guild, CONFIG);

            assert.equal(issue.label, 'Leaders role');
            assert.equal(issue.silentMention, true);
            assert.match(describeIssue(issue), /render but notify nobody/);
        });

        test('excuses it when the bot may mention any role', () => {
            const guild = fakeGuild({
                channels: { c1: ALL, c2: ALL },
                roles: { r1: false, r2: false },
                botPermissions: [PermissionFlagsBits.MentionEveryone]
            });
            assert.deepEqual(checkRouting(guild, CONFIG), []);
        });

        test('a deleted role is not reported — the mention simply renders as text', () => {
            const guild = fakeGuild({ channels: { c1: ALL, c2: ALL }, roles: { r1: true } });
            assert.deepEqual(checkRouting(guild, CONFIG), []);
        });

        // With no role set the bot falls back to @everyone, which needs the same
        // permission. This is what the daily summary relies on to be noticed.
        test('reports @everyone when no role is set and the bot may not ping', () => {
            const guild = fakeGuild({ channels: { c1: ALL, c2: ALL } });
            const issues = checkRouting(guild, { channelId: 'c1' });

            assert.equal(issues.length, 1);
            assert.equal(issues[0].everyone, true);
            assert.match(describeIssue(issues[0]), /I ping `@everyone`, but I lack/);
            assert.match(describeIssue(issues[0]), /daily summary will post without notifying anyone/);
        });

        test('says nothing about @everyone when the bot may use it', () => {
            const guild = fakeGuild({ channels: { c1: ALL }, botPermissions: [PermissionFlagsBits.MentionEveryone] });
            assert.deepEqual(checkRouting(guild, { channelId: 'c1' }), []);
        });

        // The permission is overridable per channel, so a bot that may ping in
        // one place may be silent in another.
        test('is judged per channel, not per server', () => {
            const guild = fakeGuild({
                channels: { c1: [...ALL, PermissionFlagsBits.MentionEveryone], c2: ALL },
                roles: { r1: false, r2: false }
            });
            const issues = checkRouting(guild, CONFIG);

            assert.deepEqual(
                issues.map(i => i.label),
                ['Leaders role'],
                'allowed in the members’ channel, not in the officers’'
            );
        });

        test('nothing is claimed before a channel is even chosen', () => {
            const guild = fakeGuild({ roles: { r1: false } });
            assert.deepEqual(checkRouting(guild, { mentionRole: 'r1' }), []);
        });
    });

    // This feeds the /config panel. A diagnostic that breaks the screen it
    // diagnoses is worse than no diagnostic at all.
    describe('degrading rather than throwing', () => {
        test('no guild', () => assert.deepEqual(checkRouting(null, CONFIG), []));

        test('the bot has no member object yet', () => {
            assert.deepEqual(checkRouting({ members: {} }, CONFIG), []);
        });

        test('a lookup that throws', () => {
            const guild = fakeGuild({ channels: { c1: 'throws', c2: ALL }, roles: { r1: true, r2: true } });
            assert.deepEqual(checkRouting(guild, CONFIG), []);
        });

        test('a guild missing its caches entirely', () => {
            assert.deepEqual(checkRouting({ members: { me: {} } }, CONFIG).length, 2, 'both channels read as gone');
        });
    });

    test('issueFor picks out one setting', () => {
        const guild = fakeGuild({ channels: { c1: [], c2: ALL }, roles: { r1: true, r2: true } });
        const issues = checkRouting(guild, CONFIG);

        assert.equal(issueFor(issues, 'Reminder channel').label, 'Reminder channel');
        assert.equal(issueFor(issues, 'Officer channel'), null);
    });
});

describe('not reporting the same thing twice', () => {
    const ALL_PERMS = [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks
    ];

    // With no officer role and no officer channel, leader phases ping exactly as
    // member ones do. Reporting them separately would name one problem twice.
    test('a server with no officer setup gets one @everyone warning, not two', () => {
        const guild = fakeGuild({ channels: { c1: ALL_PERMS } });
        const issues = checkRouting(guild, { channelId: 'c1' });

        assert.deepEqual(
            issues.map(i => i.label),
            ['Mention role']
        );
    });

    test('but an officer channel is checked on its own', () => {
        const guild = fakeGuild({ channels: { c1: ALL_PERMS, c2: ALL_PERMS } });
        const issues = checkRouting(guild, { channelId: 'c1', leaderChannelId: 'c2' });

        assert.deepEqual(
            issues.map(i => i.label),
            ['Mention role', 'Leaders role'],
            'two channels, two places a ping can fail'
        );
    });
});
