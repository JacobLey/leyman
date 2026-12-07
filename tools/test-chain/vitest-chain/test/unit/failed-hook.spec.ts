import { describe, expect, test } from 'vitest';
import { runFixture } from '#test/helpers/run-fixture.js';

describe('Hooks chained from a hook that fails', () => {
    test('Do not run, and report only the original failure', { timeout: 20_000 }, async () => {
        const { tests, suiteErrors } = await runFixture('failed-hook');

        expect(
            Object.fromEntries(
                Object.entries(tests).map(([name, { status, failureMessages }]) => [
                    name,
                    [status, failureMessages.map(message => message.split('\n', 1)[0])],
                ])
            )
        ).toEqual({
            'beforeAll fails skipped': ['skipped', []],
            'beforeEach fails fails': ['failed', ['Error: <beforeEach failed>']],
            'Check ran': ['passed', []],
        });
        expect(suiteErrors).toEqual(['beforeAll fails: <beforeAll failed>']);
    });
});
