import { describe, expect, test } from 'vitest';
import { runFixture } from '#test/helpers/run-fixture.js';

describe('Handle used outside the suite of its hook', () => {
    test('Fails with HookOrderError', { timeout: 20_000 }, async () => {
        const { tests: results } = await runFixture('out-of-scope');

        expect(
            Object.fromEntries(Object.entries(results).map(([name, { status }]) => [name, status]))
        ).toEqual({
            'Sibling suites A A sees port': 'passed',
            'Sibling suites B B reuses handle from A': 'failed',
            'Nested suites inner inner sees n': 'passed',
            'Nested suites other other uses handle from inner': 'failed',
        });
        expect(results['Sibling suites B B reuses handle from A']!.failureMessages[0]).toMatch(
            /^HookOrderError: beforeAll hook belongs to a suite that has finished, so its context can't reach this hook or test\./v
        );
        expect(
            results['Nested suites other other uses handle from inner']!.failureMessages[0]
        ).toMatch(/^HookOrderError: beforeEach hook has not run for this test/v);
    });

    test('Fails rather than waits when the suite of its hook does not run', {
        timeout: 20_000,
    }, async () => {
        const { tests: results } = await runFixture('out-of-scope', '-t', 'B reuses');

        expect(results['Sibling suites A A sees port']!.status).toBe('skipped');
        expect(results['Sibling suites B B reuses handle from A']!.failureMessages[0]).toMatch(
            /^HookOrderError: beforeAll hook has not run/v
        );
    });
});
