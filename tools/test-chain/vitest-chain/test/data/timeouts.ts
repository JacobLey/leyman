/**
 * Hooks and tests slower than the config's timeouts, with one of their own, run by `options.spec.ts` in its own Vitest
 * process.
 */
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { beforeAll, beforeEach, describe, test } from 'vitest-chain';

const pastTimeout = 300;
const own = 5000;

describe('Slow', () => {
    const withDb = beforeAll(async () => {
        await setTimeout(pastTimeout);
        return { db: '<DB>' };
    }, own);
    withDb.afterAll(async () => {
        await setTimeout(pastTimeout);
    }, own);
    const withUser = withDb.beforeEach(async () => {
        await setTimeout(pastTimeout);
        return { user: '<USER>' };
    }, own);
    withUser.afterEach(async () => {
        await setTimeout(pastTimeout);
    }, own);

    withUser.test('by argument', async () => setTimeout(pastTimeout), own);
    withUser.test('by option', { timeout: own }, async () => setTimeout(pastTimeout));
    withUser.test('without its own', async () => setTimeout(pastTimeout));
});

describe('Suite', { timeout: own }, () => {
    test('by its option', async () => {
        assert.equal(await setTimeout(pastTimeout, '<DONE>'), '<DONE>');
    });
});

describe('Tests', () => {
    let attempts = 0;
    beforeEach(() => {
        attempts += 1;
        return { attempt: attempts };
    }).test('retry with a fresh context', { retry: 1 }, ({ attempt }) => {
        assert.equal(attempt, 2);
    });
    test('still to be written');
});
