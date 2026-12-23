import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface Result {
    passes: { fullTitle: string }[];
    pending: { fullTitle: string }[];
    failures: { fullTitle: string; err: { message: string } }[];
}

/**
 * Run a fixture in `test/data` in its own Mocha process, with a short timeout, so that a hook waiting for context
 * that never resolves fails fast rather than passing or hanging.
 *
 * @param fixture - name of the fixture, without extension
 * @param args - extra Mocha arguments
 * @returns Mocha's JSON report
 */
export const runFixture = async (fixture: string, ...args: string[]): Promise<Result> =>
    new Promise(resolve => {
        execFile(
            process.execPath,
            [
                fileURLToPath(import.meta.resolve('mocha/bin/mocha.js')),
                '--reporter',
                'json',
                '--timeout',
                '1000',
                ...args,
                fileURLToPath(import.meta.resolve(`#test/data/${fixture}.js`)),
            ],
            // Mocha exits with the number of failures, which the report lists
            (_error, stdout) => {
                resolve(JSON.parse(stdout) as Result);
            }
        );
    });

/**
 * Full titles of the passes or failures of a report, sorted so that they can be compared regardless of order.
 *
 * @param entries - passes or failures of a report
 * @returns their full titles, sorted
 */
export const sortedTitles = (entries: readonly { fullTitle: string }[]): string[] =>
    entries.map(({ fullTitle }) => fullTitle).toSorted((a, b) => a.localeCompare(b));
