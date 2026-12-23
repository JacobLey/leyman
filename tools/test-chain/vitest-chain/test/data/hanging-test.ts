/**
 * A test and a per-test hook Vitest gives up on, run by `abandoned.spec.ts` in one worker with `hanging-hook.ts`.
 */
import { expect } from 'vitest';
import { afterEach, beforeEach, describe, test } from 'vitest-chain';

describe('Hanging test', () => {
    const withA = beforeEach(() => ({ a: 1 }));

    withA.test('passes', ({ a }) => {
        expect(a).toBe(1);
        expect(() => {
            test('inner', () => expect.unreachable());
        }).toThrow('Cannot create new');
    });

    withA.test('hangs', async () => new Promise<void>(() => {}));

    describe('and its hook', () => {
        // Hangs after a test that already failed
        afterEach(async () => new Promise<void>(() => {}));

        test('fails', () => {
            expect.unreachable();
        });
    });
});
