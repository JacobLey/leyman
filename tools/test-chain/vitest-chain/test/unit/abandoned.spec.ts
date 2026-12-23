import { describe, expect, test } from 'vitest';
import { runFixture } from '#test/helpers/run-fixture.js';

describe('Tests and hooks Vitest gives up on', () => {
    test('Leave the files their worker loads next as they are', { timeout: 20_000 }, async () => {
        // Both files leave something unsettled, so whichever runs second shows that the first didn't get in its way
        const { tests } = await runFixture(
            'hanging-hook',
            'dist-test/data/hanging-test.js',
            '--no-isolate',
            '--maxWorkers',
            '1',
            '--testTimeout',
            '100',
            '--hookTimeout',
            '100'
        );

        expect(
            Object.fromEntries(Object.entries(tests).map(([name, { status }]) => [name, status]))
        ).toEqual({
            'Hanging hook passes': 'passed',
            'Hanging hook beforeAll skipped': 'skipped',
            'Hanging test passes': 'passed',
            'Hanging test hangs': 'failed',
            'Hanging test and its hook fails': 'failed',
        });
    });
});
