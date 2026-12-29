/**
 * The long run of the differential test, run by hand: `node dist-test/hunt.js <generate|decode> <seconds> <seed>...`
 * after `nx run @leyman/e2e-genever-comparison:tsc-test`, giving each seed an equal share of the time. It prints each
 * discrepancy (shrunk) once per signature, progress to stderr, and the counts.
 */
import type { GenerateCase } from '#test/lib/schema-arbitrary.js';
import * as fc from 'fast-check';
import {
    buildGoHelper,
    generateDifference,
    GoGenerator,
    tsGenerate,
} from '#test/lib/differential.js';
import { classifyKnown, classifyKnownValue } from '#test/lib/known.js';
import { generateCaseArbitrary } from '#test/lib/schema-arbitrary.js';
import { decodeBatch } from '#test/lib/values.js';

const [mode = 'generate', secondsArg = '60', ...seedArgs] = process.argv.slice(2);
const seeds = seedArgs.length > 0 ? seedArgs.map(Number) : [1];
const msPerSeed = (Number(secondsArg) * 1000) / seeds.length;
const progressEvery = 10_000;
const schemasPerBatch = 40;

const seen = new Map<string, number>();
const count = (key: string, by = 1): number => {
    const total = (seen.get(key) ?? 0) + by;
    seen.set(key, total);
    return total;
};
const elapsed = (since: number): string => `${Math.round((performance.now() - since) / 1000)}s`;

/**
 * Runs generated schemas through both implementations until the seed's time is up.
 *
 * @param go - genever-go
 * @param seed - first seed of fast-check's runs
 */
const huntGenerate = async (go: GoGenerator, seed: number): Promise<void> => {
    const started = performance.now();
    let cases = 0;
    while (performance.now() - started < msPerSeed) {
        let counterexample: GenerateCase | undefined;
        await fc.assert(
            fc.asyncProperty(generateCaseArbitrary, async item => {
                const total = count('cases');
                if (total % progressEvery === 0) {
                    process.stderr.write(`${total} cases, ${elapsed(started)}\n`);
                }
                cases++;
                const ts = tsGenerate(item);
                count(`kind ${item.strict ? 'strict' : 'lax'} ${ts.kind}`);
                const goResult = await go.generate(item);
                if (generateDifference(ts, goResult) === null) {
                    return true;
                }
                const known = classifyKnown(ts, goResult);
                if (known !== null) {
                    count(known);
                }
                return known !== null;
            }),
            {
                seed: seed + cases,
                numRuns: 20_000,
                endOnFailure: false,
                // Without the default reporter, a discrepancy is read here rather than thrown
                noDefaultPlugins: true,
                plugins: [
                    () => ({
                        onAllRunsComplete: details => {
                            counterexample = details.counterexample?.[0];
                        },
                    }),
                ],
            }
        );
        if (counterexample === undefined) {
            continue;
        }
        const item = counterexample;
        const signature = generateDifference(tsGenerate(item), await go.generate(item))!;
        process.stdout.write(`DISCREPANCY seed=${seed}\n${JSON.stringify(item)}\n${signature}\n\n`);
        count(`new: ${signature}`);
    }
    process.stdout.write(`seed ${seed}: ${cases} cases in ${elapsed(started)}\n`);
};

/**
 * Checks batches of generated schemas and their values in both implementations until the seed's time is up.
 *
 * @param firstSeed - seed of the first batch, and one more for each next batch
 */
const huntDecode = async (firstSeed: number): Promise<void> => {
    const started = performance.now();
    let seed = firstSeed;
    while (performance.now() - started < msPerSeed) {
        process.stderr.write(`batch ${seed}, ${elapsed(started)}\n`);
        const report = await decodeBatch(seed, schemasPerBatch);
        count('cases', report.schemas);
        count('values', report.values);
        for (const finding of report.findings) {
            const known = classifyKnownValue(finding);
            if (known !== null) {
                count(known);
            } else if (count(finding.signature) === 1) {
                process.stdout.write(`FINDING seed=${seed}\n${JSON.stringify(finding)}\n\n`);
            }
        }
        for (const [key, value] of Object.entries(report.matrix)) {
            count(`matrix ${key}`, value);
        }
        seed++;
    }
    process.stdout.write(`seeds ${firstSeed} to ${seed - 1} in ${elapsed(started)}\n`);
};

await buildGoHelper();
if (mode === 'generate') {
    const go = new GoGenerator();
    for (const seed of seeds) {
        await huntGenerate(go, seed);
    }
    go.close();
} else {
    for (const seed of seeds) {
        await huntDecode(seed);
    }
}
process.stdout.write(`${JSON.stringify(Object.fromEntries(seen), null, 2)}\n`);
