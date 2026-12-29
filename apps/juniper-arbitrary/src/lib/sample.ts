import * as fc from 'fast-check';
import { xorshift128plus } from 'pure-rand/generator/xorshift128plus';

/**
 * The values `fc.sample(arbitrary, { numRuns, seed })` gives, drawn synchronously, since
 * fast-check 5's `sample` returns a promise and an arbitrary is built synchronously.
 *
 * It draws as fast-check's runner does in 4.11 and 5: from `xorshift128plus`, the default
 * `randomType` (4.11.1 [`readRandomType`](https://github.com/dubzzz/fast-check/blob/a20ed6ae8f6f66e3ce0ea26d8011705c6d105b12/packages/fast-check/src/check/runner/configuration/QualifiedParameters.ts#L137-L138),
 * 5.0.1 [`readRandomType`](https://github.com/dubzzz/fast-check/blob/7d3b9ca02463f9c9ff610f03a39f878ee229f653/packages/fast-check/src/check/runner/configuration/QualifiedParameters.ts#L75-L76)),
 * seeded once and jumped before each run, which generates through a property given the run's
 * index, so each run gets the bias `sample` gives it (4.11.1 [`toss`](https://github.com/dubzzz/fast-check/blob/a20ed6ae8f6f66e3ce0ea26d8011705c6d105b12/packages/fast-check/src/check/runner/Tosser.ts#L14-L36),
 * 5.0.1 [`toss`](https://github.com/dubzzz/fast-check/blob/7d3b9ca02463f9c9ff610f03a39f878ee229f653/packages/fast-check/src/check/runner/Tosser.ts#L9-L30)).
 *
 * @template T type of the values
 * @param arbitrary - source of values
 * @param numRuns - how many values to draw
 * @param seed - seed of the generator
 * @returns the values, in the order `fc.sample` gives them
 */
export const drawSample = <T>(arbitrary: fc.Arbitrary<T>, numRuns: number, seed: number): T[] => {
    const property = fc.property<[T]>(
        arbitrary,
        // Never runs: only the property's generate is called
        /* c8 ignore next */
        () => true
    );
    const rng = xorshift128plus(seed);
    const values: T[] = [];
    for (let runId = 0; runId < numRuns; runId++) {
        rng.jump();
        values.push(property.generate(new fc.Random(rng), runId).value[0]);
    }
    return values;
};
