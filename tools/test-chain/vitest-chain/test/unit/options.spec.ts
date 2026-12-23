import { describe, expect, test } from 'vitest';
import { runFixture } from '#test/helpers/run-fixture.js';

describe('Options of hooks, tests and suites', () => {
    test('Reach Vitest', { timeout: 20_000 }, async () => {
        const { tests, suiteErrors } = await runFixture(
            'timeouts',
            '--testTimeout',
            '100',
            '--hookTimeout',
            '100'
        );

        expect(suiteErrors).toEqual([]);
        expect(
            Object.fromEntries(Object.entries(tests).map(([name, { status }]) => [name, status]))
        ).toEqual({
            'Slow by argument': 'passed',
            'Slow by option': 'passed',
            'Slow without its own': 'failed',
            'Suite by its option': 'passed',
            'Tests retry with a fresh context': 'passed',
            'Tests still to be written': 'todo',
        });
    });
});
