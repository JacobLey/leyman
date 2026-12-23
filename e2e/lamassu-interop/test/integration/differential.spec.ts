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
const seeds = [1, 2, 3];
const policiesPerSeed = 400;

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
 * only errors, or only denials.
 *
 * @param vectors - generated vectors
 * @param vectors.cases - their cases
 * @returns how many calls of each method returned, and with what, and how many failed with each error
 */
const outcomesOf = ({ cases }: GeneratedVectors): ReadonlyMap<string, number> => {
    const outcomes = cases.flatMap(({ createError, calls }) => [
        ...(createError === undefined ? [] : [`createGate fails: ${createError}`]),
        ...calls.flatMap(({ call, result, error }) => {
            const { outcome, exact } = (result ?? {}) as {
                readonly outcome?: string;
                readonly exact?: boolean;
            };
            return [
                error === undefined ? call : `fails: ${error}`,
                ...(outcome === undefined ? [] : [`${call}: ${outcome}`]),
                ...(exact === undefined ? [] : [`${call}: ${exact ? 'exact' : 'widened'}`]),
            ];
        }),
    ]);
    const counts = new Map<string, number>();
    for (const outcome of outcomes) {
        counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
    }
    return counts;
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

            expect(vectors.invalidPolicies.length).to.be.greaterThan(50);
            const counts = outcomesOf(vectors);
            for (const outcome of [
                'apply',
                'authorize',
                'authorize: approved',
                'authorize: forbidden',
                'authorize: invalid',
                'authorize: not-found',
                'authorizeMany',
                'authorizeMany: approved',
                'authorizeMany: forbidden',
                'authorizeMany: invalid',
                'authorizeMany: not-found',
                'countExact',
                'countVisible',
                'createGate fails: usage',
                'explain',
                'fails: loader',
                'fails: row',
                'fails: thrown',
                'fails: usage',
                'filter',
                'fromCopies',
                'fromKeys',
                'page',
                'read',
                'require',
                'scope: exact',
                'scope: widened',
            ]) {
                expect(counts.get(outcome) ?? 0, outcome).to.be.greaterThan(20);
            }
            // Rarer, as each takes a write that is approved and then an applier that does it wrong
            for (const outcome of ['apply: conflict', 'fails: apply']) {
                expect(counts.get(outcome) ?? 0, outcome).to.be.greaterThan(5);
            }
        });
    }
});
