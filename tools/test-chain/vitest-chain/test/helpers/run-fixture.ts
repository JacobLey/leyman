import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Assertion {
    fullName: string;
    status: string;
    failureMessages: string[];
}

export interface Report {
    /**
     * Result of each test, by name.
     */
    tests: Record<string, Assertion>;
    /**
     * Errors of a suite rather than a test, such as a failed `beforeAll` hook, as `<suite>: <message>`.
     */
    suiteErrors: string[];
}

interface JsonReport {
    testResults: { assertionResults: Assertion[] }[];
}

/**
 * Run a fixture in `test/data` in its own Vitest process, with a short timeout, so that a hook waiting for context
 * that never resolves fails fast rather than passing or hanging.
 *
 * @param fixture - name of the fixture, without extension
 * @param args - extra Vitest arguments
 * @returns result of each test, and errors of suites
 */
export const runFixture = async (fixture: string, ...args: string[]): Promise<Report> => {
    const dir = await mkdtemp(path.join(tmpdir(), 'vitest-chain-'));
    const outputFile = path.join(dir, 'report.json');
    const suiteErrorsFile = path.join(dir, 'suite-errors.json');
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
                        new URL('../..', import.meta.resolve('#test/data/vitest.config.js'))
                    ),
                    '--config',
                    fileURLToPath(import.meta.resolve('#test/data/vitest.config.js')),
                    '--reporter',
                    'json',
                    '--outputFile.json',
                    outputFile,
                    '--reporter',
                    fileURLToPath(import.meta.resolve('#test/helpers/suite-errors-reporter.js')),
                    ...args,
                    `dist-test/data/${fixture}.js`,
                ],
                // eslint-disable-next-line n/no-process-env -- The reporter runs in the Vitest process, which only receives the path through its environment
                { env: { ...process.env, SUITE_ERRORS_FILE: suiteErrorsFile } },
                // Vitest exits non-zero when a test fails, which the report lists
                () => {
                    resolve();
                }
            );
        });
        const report = JSON.parse(await readFile(outputFile, 'utf8')) as JsonReport;
        return {
            tests: Object.fromEntries(
                report.testResults
                    .flatMap(({ assertionResults }) => assertionResults)
                    .map(assertion => [assertion.fullName, assertion])
            ),
            suiteErrors: JSON.parse(await readFile(suiteErrorsFile, 'utf8')) as string[],
        };
    } finally {
        await rm(dir, { recursive: true });
    }
};
