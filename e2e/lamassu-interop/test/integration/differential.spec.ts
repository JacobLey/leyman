import type { Context } from 'mocha';
import type { GeneratedVectors } from '#test/helpers/vectors.js';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { before, suite } from 'mocha-chain';
import { generateVectors, writeVectors } from '#test/helpers/vectors.js';

/**
 * Fixed seeds, so every run checks the same cases. To hunt, run more of them, with more policies each: none of that is
 * part of the test.
 */
const seeds = [1, 9, 17];
const policiesPerSeed = 300;

const goProject = path.join(import.meta.dirname, '../../../../tools/lamassu/go');
// Built into the package, and gitignored, with the vectors beside it
const goTests = path.join(import.meta.dirname, '../../bin/lamassu.test');
const vectorsDirectory = path.join(import.meta.dirname, '../../vectors');

/**
 * Runs Go's own tests of the shared vectors on others.
 *
 * @param directory - holds the vectors
 * @returns the tests' output
 * @rejects {Error} when a test fails, with the failures, which name their cases
 */
const runGoTests = async (directory: string): Promise<string> => {
    const tests = '^(TestCases|TestInvalidPolicies|TestDescriptions)$';
    try {
        const { stdout } = await promisify(execFile)(
            goTests,
            ['-vectors', directory, '-test.v', '-test.run', tests],
            { cwd: goProject, maxBuffer: 2 ** 28 }
        );
        return stdout;
    } catch (error) {
        const { stdout } = error as { readonly stdout: string };
        const failures = stdout.split('\n').filter(line => !/^\s*(?:===|--- PASS)/v.test(line));
        throw new Error(failures.join('\n'), { cause: error });
    }
};

/**
 * Counts how the calls of the cases went, so a change to the generator or the library can't leave the test comparing
 * only errors.
 *
 * @param vectors - generated vectors
 * @param vectors.cases - their cases
 * @returns how many calls of each method returned
 */
const answered = ({ cases }: GeneratedVectors): ReadonlyMap<string, number> => {
    const calls = cases.flatMap(each => each.calls).filter(call => call.error === undefined);
    return new Map(
        [...Map.groupBy(calls, call => call.call)].map(([name, of]) => [name, of.length])
    );
};

suite('Go answers generated cases as TypeScript does', () => {
    const withGo = before(async function (this: Context) {
        this.timeout(120_000);
        // Go's build cache keeps a rebuild to a few seconds
        await promisify(execFile)('go', ['test', '-c', '-o', goTests, '.'], { cwd: goProject });
    });

    for (const seed of seeds) {
        withGo.test(`Seed ${seed}`, async function (this: Context) {
            this.timeout(60_000);
            const vectors = await generateVectors(seed, policiesPerSeed);
            const directory = path.join(vectorsDirectory, String(seed));
            await writeVectors(directory, vectors);

            const output = await runGoTests(directory);
            expect(output).to.contain(`generated: ${vectors.cases.length} cases`);
            expect(output).to.contain('skipped 0 cases');

            expect(vectors.invalidPolicies.length).to.be.greaterThan(5);
            const counts = answered(vectors);
            for (const call of [
                'apply',
                'authorize',
                'authorizeMany',
                'countExact',
                'countVisible',
                'explain',
                'filter',
                'fromCopies',
                'fromKeys',
                'page',
                'read',
                'require',
                'scope',
            ]) {
                expect(counts.get(call) ?? 0, call).to.be.greaterThan(20);
            }
        });
    }
});
