import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

interface Assertion {
    fullName: string;
    status: string;
    failureMessages: string[];
}

interface Report {
    testResults: { assertionResults: Assertion[] }[];
}

/**
 * Run the out-of-scope fixture in its own Vitest process, with a short timeout, so that a hook waiting for context
 * that never resolves fails fast rather than passing or hanging.
 *
 * @param args - extra Vitest arguments
 * @returns result of each test, by name
 */
const runFixture = async (...args: string[]): Promise<Record<string, Assertion>> => {
    const dir = await mkdtemp(path.join(tmpdir(), 'vitest-chain-'));
    const outputFile = path.join(dir, 'report.json');
    try {
        await new Promise<void>(resolve => {
            execFile(
                process.execPath,
                [
                    fileURLToPath(
                        new URL('vitest.mjs', import.meta.resolve('vitest/package.json'))
                    ),
                    'run',
                    '--root',
                    fileURLToPath(
                        new URL('../..', import.meta.resolve('#test/data/out-of-scope.js'))
                    ),
                    '--config',
                    fileURLToPath(import.meta.resolve('#test/data/vitest.config.js')),
                    '--reporter',
                    'json',
                    '--outputFile',
                    outputFile,
                    ...args,
                ],
                // Vitest exits non-zero when a test fails, which the report lists
                () => {
                    resolve();
                }
            );
        });
        const report = JSON.parse(await readFile(outputFile, 'utf8')) as Report;
        return Object.fromEntries(
            report.testResults
                .flatMap(({ assertionResults }) => assertionResults)
                .map(assertion => [assertion.fullName, assertion])
        );
    } finally {
        await rm(dir, { recursive: true });
    }
};

describe('Handle used outside the suite of its hook', () => {
    test('Fails with HookOrderError', { timeout: 20_000 }, async () => {
        const results = await runFixture();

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
        const results = await runFixture('-t', 'B reuses');

        expect(results['Sibling suites A A sees port']!.status).toBe('skipped');
        expect(results['Sibling suites B B reuses handle from A']!.failureMessages[0]).toMatch(
            /^HookOrderError: beforeAll hook has not run/v
        );
    });
});
