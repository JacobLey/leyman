/**
 * A one-time hook Vitest gives up on, run by `abandoned.spec.ts` in one worker with `hanging-test.ts`.
 */
import { expect } from 'vitest';
import { beforeAll, beforeEach, describe, test } from 'vitest-chain';

describe('Hanging hook', () => {
    beforeEach(() => ({ a: 1 })).test('passes', ({ a }) => {
        expect(a).toBe(1);
    });

    describe('beforeAll', () => {
        beforeAll(async () => new Promise<void>(() => {}));

        // eslint-disable-next-line sonarjs/assertions-in-tests -- Never runs, as the hook before it fails
        test('skipped', () => {});
    });
});
