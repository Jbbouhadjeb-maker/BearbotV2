const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { createReminderFiresRepo } = require('../../src/storage/repos/reminderFires');
const { openTestDb } = require('../helpers/testDb');

const repo = () => createReminderFiresRepo(openTestDb());
const AT = new Date('2026-09-15T12:00:00.000Z');

describe('reminder fires repo', () => {
    // This is the whole point of the table: the first caller wins, everyone
    // else is told to stand down, so a reminder is sent at most once.
    test('a fire can only be claimed once', async () => {
        const fires = repo();
        assert.equal(await fires.claim('e1', AT, 'sent'), true);
        assert.equal(await fires.claim('e1', AT, 'sent'), false, 'the second claim loses');
        assert.equal(await fires.statusOf('e1', AT), 'sent');
    });

    test('a claimed fire cannot be re-claimed with a different status', async () => {
        const fires = repo();
        await fires.claim('e1', AT, 'sent');
        assert.equal(await fires.claim('e1', AT, 'missed'), false);
        assert.equal(await fires.statusOf('e1', AT), 'sent', 'the original status stands');
    });

    test('different instants of the same event are independent', async () => {
        const fires = repo();
        const later = new Date(AT.getTime() + 86400000);
        assert.equal(await fires.claim('e1', AT, 'sent'), true);
        assert.equal(await fires.claim('e1', later, 'sent'), true);
        assert.equal(await fires.count(), 2);
    });

    test('accepts a Date or an ISO string for the same instant', async () => {
        const fires = repo();
        await fires.claim('e1', AT, 'sent');
        assert.equal(await fires.claim('e1', AT.toISOString(), 'sent'), false, 'same instant, same row');
        assert.equal(await fires.statusOf('e1', AT.toISOString()), 'sent');
    });

    test('an unclaimed fire has no status', async () => {
        assert.equal(await repo().statusOf('nobody', AT), null);
    });

    test('prune removes records older than the cutoff and keeps the rest', async () => {
        const fires = repo();
        const old = new Date('2026-01-01T00:00:00.000Z');
        await fires.claim('old', old, 'sent');
        await fires.claim('new', AT, 'sent');

        const removed = await fires.prune(new Date('2026-06-01T00:00:00.000Z'));

        assert.equal(removed, 1);
        assert.equal(await fires.statusOf('old', old), null);
        assert.equal(await fires.statusOf('new', AT), 'sent');
    });

    test('only known statuses are accepted', async () => {
        await assert.rejects(() => repo().claim('e1', AT, 'maybe'), /CHECK constraint failed/);
    });

    // The claim reserves the slot before the send, so it cannot know the outcome.
    // setStatus is the correction afterwards.
    describe('recording what became of a fire', () => {
        test('overwrites the claimed status', async () => {
            const fires = repo();
            await fires.claim('e1', AT, 'sent');

            assert.equal(await fires.setStatus('e1', AT, 'failed'), true);
            assert.equal(await fires.statusOf('e1', AT), 'failed');
        });

        // The distinction the whole fix rests on: correcting the label must not
        // release the claim, or a failure becomes a retry.
        test('leaves the claim taken, so nothing is retried', async () => {
            const fires = repo();
            await fires.claim('e1', AT, 'sent');
            await fires.setStatus('e1', AT, 'failed');

            assert.equal(await fires.claim('e1', AT, 'sent'), false, 'still claimed');
            assert.equal(await fires.count(), 1);
        });

        test('all four statuses are allowed, and nothing else is', async () => {
            const fires = repo();
            await fires.claim('e1', AT, 'sent');
            for (const status of ['sent', 'missed', 'failed', 'skipped']) {
                await fires.setStatus('e1', AT, status);
                assert.equal(await fires.statusOf('e1', AT), status);
            }
            await assert.rejects(() => fires.setStatus('e1', AT, 'probably'), /CHECK constraint failed/);
        });

        test('says so when there is no such fire', async () => {
            assert.equal(await repo().setStatus('nobody', AT, 'failed'), false);
        });
    });
});
