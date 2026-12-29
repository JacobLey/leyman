import * as fc from 'fast-check';
import { UnsatisfiableSchemaError } from './errors.js';

/**
 * How many values in a row may be rejected before giving up on generating one.
 *
 * Far more than any schema that generates reasonably needs, so that it only trips on one that
 * would otherwise be slow and useless.
 */
const maxAttempts = 1000;

/**
 * What `shrink` returns: a `Stream` in fast-check 4 and a native iterator in 5. Both have the
 * `filter` used here, so one source supports either major
 * ([migration guide](https://fast-check.dev/docs/migration-guide/from-4.x-to-5.x/#replace-stream)).
 *
 * @template T type of the values
 */
type Shrinks<T> = ReturnType<fc.Arbitrary<T>['shrink']>;

/**
 * `.filter()` for a predicate that may never pass. fast-check's retries forever, so a schema
 * nothing can satisfy would hang the test run rather than fail it.
 *
 * @template T type of the values
 */
class FilteredArbitrary<T> extends fc.Arbitrary<T> {
    readonly #arbitrary: fc.Arbitrary<T>;
    readonly #path: string;
    readonly #isValid: (value: T) => boolean;

    public constructor(arbitrary: fc.Arbitrary<T>, isValid: (value: T) => boolean, path: string) {
        super();
        this.#arbitrary = arbitrary;
        this.#isValid = isValid;
        this.#path = path;
    }

    public override generate(random: fc.Random, biasFactor: number | undefined): fc.Value<T> {
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const value = this.#arbitrary.generate(random, biasFactor);
            if (this.#isValid(value.value)) {
                return value;
            }
        }
        throw new UnsatisfiableSchemaError(
            `No valid value found in ${maxAttempts} attempts`,
            this.#path
        );
    }

    public override canShrinkWithoutContext(value: unknown): value is T {
        return this.#arbitrary.canShrinkWithoutContext(value) && this.#isValid(value);
    }

    public override shrink(value: T, context: unknown): Shrinks<T> {
        return this.#arbitrary.shrink(value, context).filter(shrunk => this.#isValid(shrunk.value));
    }
}

/**
 * Keep only the values that pass, failing loudly if none do.
 *
 * @param arbitrary - source of values
 * @param isValid - whether to keep a value
 * @param path - schema path, for the error when nothing passes
 * @returns arbitrary of the values that pass
 */
export const filtered = <T>(
    arbitrary: fc.Arbitrary<T>,
    isValid: (value: T) => boolean,
    path: string
): fc.Arbitrary<T> => new FilteredArbitrary(arbitrary, isValid, path);

/**
 * An arbitrary defined later, for schemas that reach themselves.
 *
 * @template T type of the values
 */
export class LazyArbitrary<T> extends fc.Arbitrary<T> {
    readonly #path: string;
    readonly #resolve: () => fc.Arbitrary<T>;

    public constructor(resolve: () => fc.Arbitrary<T>, path: string) {
        super();
        this.#resolve = resolve;
        this.#path = path;
    }

    public override generate(random: fc.Random, biasFactor: number | undefined): fc.Value<T> {
        try {
            return this.#resolve().generate(random, biasFactor);
        } catch (error) {
            // Every path through a schema like `{ next: <itself> }` requires going one level deeper
            if (error instanceof RangeError) {
                throw new UnsatisfiableSchemaError('Recursion never bottoms out', this.#path);
            }
            throw error;
        }
    }

    public override canShrinkWithoutContext(value: unknown): value is T {
        return this.#resolve().canShrinkWithoutContext(value);
    }

    public override shrink(value: T, context: unknown): Shrinks<T> {
        return this.#resolve().shrink(value, context);
    }
}

/**
 * Draws in a row allowed per distinct item found, see {@link repeatBudget}.
 */
const repeatsPerItem = 16;

/**
 * How many draws in a row may turn up no new item before the items are taken to have no more
 * distinct values, once `found` have turned up.
 *
 * A coupon collector: of `n` values drawn evenly, with `found` of them seen, a draw is new with
 * probability `(n - found) / n`, so the last one takes `n` draws on average. Allowing `16` times
 * that misses a value that exists with probability `e ** -16`, about 1e-7, however many values
 * there are. At least 1000, for a few values drawn unevenly, as a union draws its types evenly
 * before their values. Draws stay seeded by `random`, so whether it gives up is the same every run
 * of a seed.
 *
 * @param found - distinct items seen so far
 * @returns draws in a row without a new item before giving up
 */
const repeatBudget = (found: number): number => Math.max(maxAttempts, repeatsPerItem * (found + 1));

/**
 * Constraints of `uniqueArray`: fast-check's, with the selector items are compared by.
 *
 * @template T type of the items
 */
type UniqueArrayConstraints<T> = fc.UniqueArraySharedConstraints & {
    readonly minLength: number;
    readonly selector: (item: T) => unknown;
};

/**
 * `fc.uniqueArray` for items that may have fewer distinct values than `minLength`, such as
 * `{ items: { type: 'string', pattern: '^[ab]$' }, uniqueItems: true, minItems: 3 }`. fast-check
 * retries forever when an array comes up short, so first the items must reach `minLength` distinct
 * values, giving up once too many draws in a row turn up nothing new (see {@link repeatBudget}).
 * How many distinct values the items have is a property of the schema, so only the first array
 * checks.
 *
 * @template T type of the items
 */
class UniqueArrayArbitrary<T> extends fc.Arbitrary<T[]> {
    readonly #items: fc.Arbitrary<T>;
    readonly #arrays: fc.Arbitrary<T[]>;
    readonly #minLength: number;
    readonly #selector: (item: T) => unknown;
    readonly #path: string;
    #isChecked = false;

    public constructor(
        items: fc.Arbitrary<T>,
        constraints: UniqueArrayConstraints<T>,
        path: string
    ) {
        super();
        this.#items = items;
        this.#arrays = fc.uniqueArray(items, constraints);
        this.#minLength = constraints.minLength;
        this.#selector = constraints.selector;
        this.#path = path;
    }

    public override generate(random: fc.Random, biasFactor: number | undefined): fc.Value<T[]> {
        if (!this.#isChecked) {
            this.#check(random.clone());
            this.#isChecked = true;
        }
        return this.#arrays.generate(random, biasFactor);
    }

    public override canShrinkWithoutContext(value: unknown): value is T[] {
        return this.#arrays.canShrinkWithoutContext(value);
    }

    public override shrink(value: T[], context: unknown): Shrinks<T[]> {
        return this.#arrays.shrink(value, context);
    }

    /**
     * Throw unless the items reach `minLength` distinct values before {@link repeatBudget} draws in
     * a row repeat ones already seen.
     *
     * @param random - a copy of the random source, so the arrays generated stay the same
     * @throws {UnsatisfiableSchemaError} when the items repeat too often to fill `minLength`
     */
    #check(random: fc.Random): void {
        const seen = new Set<unknown>();
        let draws = 0;
        let repeats = 0;
        while (seen.size < this.#minLength) {
            const { size } = seen;
            seen.add(this.#selector(this.#items.generate(random, undefined).value));
            draws++;
            repeats = seen.size > size ? 0 : repeats + 1;
            if (repeats === repeatBudget(seen.size)) {
                throw new UnsatisfiableSchemaError(
                    `Found ${seen.size} distinct items in ${draws} draws, ${this.#minLength} needed: the last ${repeats} found nothing new`,
                    this.#path
                );
            }
        }
    }
}

/**
 * Arrays without duplicates, failing loudly if the items can't fill `minLength`.
 *
 * @param items - source of items
 * @param constraints - `fc.uniqueArray` constraints, with the selector items are compared by
 * @param path - schema path, for the error when there aren't enough distinct items
 * @returns arbitrary of arrays without duplicates
 */
export const uniqueArray = <T>(
    items: fc.Arbitrary<T>,
    constraints: UniqueArrayConstraints<T>,
    path: string
): fc.Arbitrary<T[]> => new UniqueArrayArbitrary(items, constraints, path);
