import type { Context } from 'mocha';
import type { Schema } from 'juniper';
import type { JuniperValidator } from 'juniper-validator';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeValidator } from 'juniper-validator';
import { before, suite } from 'mocha-chain';
import { generatedSchema, randomValue } from '#test/helpers/generated-schemas.js';
import { importStandalone } from '#test/helpers/standalone.js';

// Generated Juniper schemas, each validated by `makeValidator` and by a module `standaloneModule` generated for all of
// them, on values from juniper-arbitrary, those values changed at one place, and random JSON. Fixed seeds keep every
// run the same.

const remove = Symbol('remove');

/**
 * Paths to every value within a JSON value, itself included.
 *
 * @param value - JSON value
 * @returns paths, by property name and array index
 */
const pathsOf = (value: unknown): PropertyKey[][] => {
    let children: [PropertyKey, unknown][] = [];
    if (Array.isArray(value)) {
        children = value.map((item, index) => [index, item]);
    } else if (typeof value === 'object' && value !== null) {
        children = Object.entries(value);
    }
    return [[], ...children.flatMap(([key, child]) => pathsOf(child).map(path => [key, ...path]))];
};

/**
 * Change a JSON value at one place, by replacing or removing what is there.
 *
 * @param value - JSON value
 * @param path - path to the value to change, from {@link pathsOf}
 * @param replacement - what to put there, or `remove` to remove it (a root value is replaced by `null`)
 * @returns a changed copy
 */
const changeAt = (value: unknown, path: readonly PropertyKey[], replacement: unknown): unknown => {
    if (path.length === 0) {
        return replacement === remove ? null : replacement;
    }
    const copy = structuredClone(value) as Record<PropertyKey, unknown>;
    let parent = copy;
    const parentPath = path.slice(0, -1);
    for (const key of parentPath) {
        parent = parent[key] as Record<PropertyKey, unknown>;
    }
    const last = path.at(-1)!;
    if (replacement !== remove) {
        parent[last] = replacement;
    } else if (Array.isArray(parent)) {
        parent.splice(last as number, 1);
    } else {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- A property chosen at random
        delete parent[last];
    }
    return copy;
};

/**
 * Values that likely fail a schema: valid ones, changed at one place.
 *
 * @param valid - values the schema accepts
 * @returns arbitrary of changed values
 */
const changed = (valid: fc.Arbitrary<unknown>): fc.Arbitrary<unknown> =>
    valid.chain(value =>
        fc
            .tuple(fc.constantFrom(...pathsOf(value)), fc.oneof(fc.constant(remove), randomValue))
            .map(([path, replacement]) => changeAt(value, path, replacement))
    );

/**
 * What validating a value gives: its result, or what it threw (with `allErrors`, Ajv throws on some schemas).
 *
 * @param validator - validator to compare
 * @param value - value to validate
 * @returns result, or the message of what was thrown
 */
const outcome = (validator: JuniperValidator<unknown>, value: unknown): unknown => {
    try {
        return validator.validate(value);
    } catch (error) {
        return { thrown: String(error) };
    }
};

suite('Pre-built validators', () => {
    const withValidators = before(async function (this: Context) {
        this.timeout(60_000);
        const schemas: Record<string, Schema<unknown>> = {};
        const runtime: Record<
            string,
            readonly [JuniperValidator<unknown>, JuniperValidator<unknown>]
        > = {};
        const values: Record<string, fc.Arbitrary<unknown>> = {};
        const sampled = await fc.sample(generatedSchema, { numRuns: 150, seed: 20_261_205 });
        for (const [index, schema] of sampled.entries()) {
            const key = `schema${index}`;
            try {
                runtime[key] = [makeValidator(schema), makeValidator(schema, { allErrors: true })];
            } catch {
                // Rejected by strict mode, or two schemas defined under one name, which Juniper refuses
                continue;
            }
            schemas[key] = schema;
            try {
                // Drawn up front: for a schema few values match, juniper-arbitrary may only find some of the time
                const valid = fc.constantFrom(
                    ...(await fc.sample(makeArbitrary(schema), { numRuns: 10, seed: index }))
                );
                values[key] = fc.oneof(valid, changed(valid), randomValue);
            } catch {
                // Nothing matches the schema, or nothing juniper-arbitrary can aim at
                values[key] = randomValue;
            }
        }
        const [prebuilt, prebuiltAllErrors] = await Promise.all([
            importStandalone({ schemas }),
            importStandalone({ schemas, ajv: { allErrors: true } }),
        ]);
        return { prebuilt, prebuiltAllErrors, runtime, values };
    });

    withValidators.test(
        'Have the same results and issues as makeValidator',
        async function (this: Context, { prebuilt, prebuiltAllErrors, runtime, values }) {
            this.timeout(30_000);
            const keys = Object.keys(runtime);
            // Enough schemas pass strict mode to compare on
            expect(keys.length).to.be.greaterThan(50);
            const counts = { accepted: 0, rejected: 0 };
            await fc.assert(
                fc.property(
                    fc.constantFrom(...keys).chain(key => fc.tuple(fc.constant(key), values[key]!)),
                    ([key, value]) => {
                        const [validator, allErrors] = runtime[key]!;
                        counts[prebuilt[key]!.is(value) ? 'accepted' : 'rejected']++;
                        expect(outcome(prebuilt[key]!, value)).to.deep.equal(
                            outcome(validator, value)
                        );
                        expect(outcome(prebuiltAllErrors[key]!, value)).to.deep.equal(
                            outcome(allErrors, value)
                        );
                    }
                ),
                { numRuns: 2000, seed: 20_261_205 }
            );
            // Both outcomes are compared, often
            expect(counts.accepted).to.be.greaterThan(200);
            expect(counts.rejected).to.be.greaterThan(200);
        }
    );
});
