import type { Branch, Contains, SchemaNode, TypeName } from './flatten.js';
import * as fc from 'fast-check';
import { UnsatisfiableSchemaError } from './errors.js';
import { filtered, LazyArbitrary, uniqueArray } from './filtered-arbitrary.js';
import { flatten } from './flatten.js';
import { canonicalJson } from './json.js';
import { numberArbitrary } from './numbers.js';
import { SchemaIndex } from './refs.js';
import { stringArbitrary, stringsMatching } from './strings.js';

type ValueArbitrary = fc.Arbitrary<unknown>;

/**
 * Marks an optional property left out, since a generated value never holds `undefined`.
 */
const absent = Symbol('absent');

/**
 * Undeclared properties are valid unless forbidden, and worth generating since real payloads
 * have them, but a few are enough to not drown out the declared ones.
 */
const maxOpenProperties = 3;

// Through JSON because `jsonValue()` nests `-0`, which isn't one (see `withoutNegativeZero`)
const anyValue: ValueArbitrary = fc
    .jsonValue({ maxDepth: 2 })
    // eslint-disable-next-line unicorn/prefer-structured-clone -- JSON is the point
    .map(value => JSON.parse(JSON.stringify(value)) as unknown);

/**
 * The most items, characters or properties a value must hold for it to be generated (`minItems`, `minContains`,
 * `minLength`, `minProperties`). One value of about this many already takes seconds, and many more run out of memory.
 */
const maxSize = 100_000;

/**
 * Throws when the values of a type must hold more than `maxSize` of something.
 *
 * @param least - fewest a value holds
 * @param what - items, characters or properties, of which type
 * @param path - JSON Pointer to the schema
 * @throws {UnsatisfiableSchemaError} when that is more than `maxSize`
 */
const checkSize = (least: number, what: string, path: string): void => {
    if (least > maxSize) {
        throw new UnsatisfiableSchemaError(
            `${what} of at least ${least} is more than the ${maxSize} a generated value holds`,
            path
        );
    }
};

/**
 * How deep a recursive schema goes. Each level multiplies the size of a value by its branching,
 * so this is small: deeper values add little that a few levels haven't already exercised.
 */
const maxDepth = 4;

interface Built {
    readonly arbitrary: ValueArbitrary;
    /**
     * Whether it reaches a schema still being built, so isn't guaranteed to bottom out.
     * At the depth limit fast-check takes the first choice, which must be one that does.
     */
    readonly recursive: boolean;
    /**
     * At most how many different values (by {@link canonicalJson}) match, when the schema alone
     * bounds them: `null`, booleans, enums and integers between bounds. Unset when unbounded or
     * unknown.
     */
    readonly distinct?: number;
}

/**
 * At most how many different values the results match together.
 *
 * @param results - built parts
 * @returns sum of their counts, or undefined when any is unknown
 */
const sumDistinct = (results: readonly Built[]): number | undefined => {
    let sum = 0;
    for (const { distinct } of results) {
        if (distinct === undefined) {
            return undefined;
        }
        sum += distinct;
    }
    return sum;
};

/**
 * How many different values a list holds, as JSON Schema compares them.
 *
 * @param values - JSON values
 * @returns count of distinct values
 */
const countDistinct = (values: readonly unknown[]): number => {
    const distinct = new Set(values.map(value => canonicalJson(value)));
    return distinct.size;
};

/**
 * A property of a generated object.
 */
type Entry = readonly [string, unknown];

interface BuiltType extends Built {
    /**
     * Whether every value is valid, so no validator is needed for this part of the schema.
     */
    readonly exact: boolean;
}

/**
 * Nothing can match a schema, because of one part of it.
 */
interface Unmatched {
    /**
     * Path of the part responsible: the deepest one that alone rules out every value.
     */
    readonly unmatchedAt: string;
}

const isUnmatched = (outcome: Built | Unmatched): outcome is Unmatched => 'unmatchedAt' in outcome;

/**
 * {@link Unmatched} for a schema wherever it is reached, as the path of the part responsible
 * relative to the schema's own. Every part a schema is built from lies below its path, including
 * what its `$ref`s resolve to, which is built at the path of the `$ref`.
 */
interface UnmatchedBelow {
    readonly unmatchedBelow: string;
}

/**
 * The part responsible when every way of satisfying a schema failed: the one they all failed on,
 * or the schema itself when they failed on different parts (each `anyOf` branch on its own).
 *
 * @param failures - why each way failed
 * @param path - path of the schema
 * @returns why the schema matches nothing
 */
const unmatchedBy = (failures: readonly Unmatched[], path: string): Unmatched => {
    const [first, ...rest] = failures;
    return first && rest.every(({ unmatchedAt }) => unmatchedAt === first.unmatchedAt)
        ? first
        : { unmatchedAt: path };
};

/**
 * Items generated because a `contains` needs them, rather than by chance.
 */
interface HeldItems {
    readonly built: Built;
    readonly count: number;
}

/**
 * One way to lay out an array so that it satisfies every `contains`.
 */
interface ArrayPlan {
    /**
     * Items after the prefix, among the others there.
     */
    readonly held: readonly HeldItems[];
    /**
     * Fewest prefix items an array has, to keep those a `contains` needs.
     */
    readonly leastPrefix: number;
    readonly prefix: readonly Built[];
}

/**
 * Whether `patternProperties` covers a key, leaving it out of what `additionalProperties` applies to.
 *
 * @param patterns - `patternProperties` keys
 * @param key - property name
 * @returns if a pattern matches
 */
const isCoveredByPattern = (patterns: readonly RegExp[], key: string): boolean =>
    patterns.some(pattern => pattern.test(key));

const mergePrefixes = (
    prefixItems: readonly (readonly SchemaNode[])[]
): readonly (readonly SchemaNode[])[] => {
    const merged: SchemaNode[][] = [];
    for (const prefix of prefixItems) {
        for (const [index, node] of prefix.entries()) {
            merged[index] = [...(merged[index] ?? []), node];
        }
    }
    return merged;
};

/**
 * Whether a value has any of the types, to drop `enum` values that can never validate.
 *
 * @param value - JSON value
 * @param types - allowed types
 * @returns if its type is allowed
 */
const hasAnyType = (value: unknown, types: ReadonlySet<TypeName>): boolean => {
    if (value === null) {
        return types.has('null');
    }
    if (Array.isArray(value)) {
        return types.has('array');
    }
    if (typeof value === 'number') {
        return (
            types.has('number') ||
            // eslint-disable-next-line unicorn/prefer-number-is-safe-integer -- JSON Schema's `integer` has no size limit
            (types.has('integer') && Number.isInteger(value))
        );
    }
    return types.has(typeof value as TypeName);
};

// `number` already generates integers
const effectiveTypes = (types: ReadonlySet<TypeName>): readonly TypeName[] =>
    [...types].filter(type => type !== 'integer' || !types.has('number'));

export interface BuilderParams {
    readonly root: SchemaNode;
    /**
     * Compile a validator of one part of the schema, only called when its values need checking.
     */
    readonly validatorFor: (node: SchemaNode, path: string) => (value: unknown) => boolean;
}

/**
 * Builds arbitraries from one root schema, sharing them across its parts.
 */
export class Builder {
    readonly #depthIdentifier = fc.createDepthIdentifier();
    /**
     * Built schemas by content (and base URI, see {@link SchemaIndex.keyOf}), so a schema reaching
     * itself finds its own entry.
     * Unmatched when nothing can match, wherever the schema is reached. Absent while still being built.
     */
    readonly #memo = new Map<string, Built | UnmatchedBelow>();
    readonly #inProgress = new Set<string>();
    readonly #params: BuilderParams;
    readonly #index: SchemaIndex;

    public constructor(params: BuilderParams) {
        this.#params = params;
        this.#index = new SchemaIndex(params.root);
    }

    /**
     * Build an arbitrary of a schema, sharing what it has already built for the same content.
     *
     * @param node - schema
     * @param path - path of the schema, for errors
     * @returns arbitrary of the schema's values
     * @throws {UnsatisfiableSchemaError} when nothing can match, at the part of the schema responsible
     */
    public build(node: SchemaNode, path: string): ValueArbitrary {
        const built = this.#build(node, path);
        if (isUnmatched(built)) {
            throw new UnsatisfiableSchemaError('Nothing can match this schema', built.unmatchedAt);
        }
        return built.arbitrary;
    }

    #build(node: SchemaNode, path: string): Built | Unmatched {
        const key = this.#index.keyOf(node);
        const memoized = this.#memo.get(key);
        if (memoized !== undefined) {
            return 'unmatchedBelow' in memoized
                ? { unmatchedAt: `${path}${memoized.unmatchedBelow}` }
                : memoized;
        }
        if (this.#inProgress.has(key)) {
            return {
                arbitrary: new LazyArbitrary(() => {
                    const resolved = this.#memo.get(key);
                    if (!resolved || 'unmatchedBelow' in resolved) {
                        throw new UnsatisfiableSchemaError('Recursion never bottoms out', path);
                    }
                    return resolved.arbitrary;
                }, path),
                recursive: true,
            };
        }
        this.#inProgress.add(key);
        const built = this.#buildUncached(node, path);
        this.#inProgress.delete(key);
        this.#memo.set(
            key,
            isUnmatched(built) ? { unmatchedBelow: built.unmatchedAt.slice(path.length) } : built
        );
        return built;
    }

    #buildUncached(node: SchemaNode, path: string): Built | Unmatched {
        const outcomes = flatten(this.#index, node).flatMap(branch =>
            this.#buildBranch(branch, path)
        );
        const results = outcomes.filter((outcome): outcome is BuiltType => !isUnmatched(outcome));
        const chosen = this.#choose(results);
        if (!chosen) {
            return unmatchedBy(
                outcomes.filter(outcome => isUnmatched(outcome)),
                path
            );
        }
        return results.every(result => result.exact)
            ? chosen
            : {
                  arbitrary: filtered(chosen.arbitrary, this.#lazyValidator(node, path), path),
                  recursive: chosen.recursive,
                  // Filtering only removes values
                  ...(chosen.distinct !== undefined && { distinct: chosen.distinct }),
              };
    }

    #lazyValidator(node: SchemaNode, path: string): (value: unknown) => boolean {
        let validator: ((value: unknown) => boolean) | undefined;
        return value => {
            validator ??= this.#params.validatorFor(node, path);
            return validator(value);
        };
    }

    #choose(results: readonly Built[]): Built | null {
        const [first, ...rest] = results.toSorted(
            (a, b) => Number(a.recursive) - Number(b.recursive)
        );
        if (!first) {
            return null;
        }
        if (rest.length === 0) {
            return first;
        }
        // Only a choice that leads back into the schema needs to stop at the depth limit. Any other
        // would always take its first choice there, so deep values would all be the same type, and
        // `uniqueItems` arrays of them couldn't fill `minItems`
        const isDepthLimited = rest.some(result => result.recursive);
        const distinct = sumDistinct(results);
        return {
            arbitrary: fc.oneof(
                {
                    ...(isDepthLimited && { maxDepth, depthIdentifier: this.#depthIdentifier }),
                    withCrossShrink: true,
                },
                first.arbitrary,
                ...rest.map(result => result.arbitrary)
            ),
            recursive: first.recursive,
            ...(distinct !== undefined && { distinct }),
        };
    }

    /**
     * Only `oneof` and `option` count depth, and at the limit they take their first choice, so a
     * recursive collection offers the smallest one it can be first, or it would never stop.
     *
     * @param smallest - collection at its minimum size
     * @param collection - collection at any size
     * @returns collection that stops growing at the depth limit
     */
    #limitDepth<T>(smallest: fc.Arbitrary<T>, collection: fc.Arbitrary<T>): fc.Arbitrary<T> {
        return fc.oneof({ maxDepth, depthIdentifier: this.#depthIdentifier }, smallest, collection);
    }

    #buildBranch(branch: Branch, path: string): (BuiltType | Unmatched)[] {
        if (branch.enum) {
            const allowed = branch.enum.filter(value => hasAnyType(value, branch.types));
            const [first, ...rest] = allowed;
            if (allowed.length === 0) {
                return [{ unmatchedAt: path }];
            }
            return [
                {
                    arbitrary: rest.length === 0 ? fc.constant(first) : fc.constantFrom(...allowed),
                    // Whatever else the branch says about these values is left to the validator
                    exact: false,
                    recursive: false,
                    distinct: countDistinct(allowed),
                },
            ];
        }
        const isExact = !branch.residual;
        return effectiveTypes(branch.types).map(type => {
            const outcome = this.#buildType(branch, type, path);
            return isUnmatched(outcome) ? outcome : { ...outcome, exact: outcome.exact && isExact };
        });
    }

    #buildType(branch: Branch, type: TypeName, path: string): BuiltType | Unmatched {
        if (type === 'null') {
            return { arbitrary: fc.constant(null), exact: true, recursive: false, distinct: 1 };
        }
        if (type === 'boolean') {
            return { arbitrary: fc.boolean(), exact: true, recursive: false, distinct: 2 };
        }
        if (type === 'array') {
            return this.#buildArray(branch, path);
        }
        if (type === 'object') {
            return this.#buildObject(branch, path);
        }
        if (type === 'string' && branch.minLength <= branch.maxLength) {
            checkSize(branch.minLength, 'A string', path);
        }
        const result =
            type === 'string'
                ? stringArbitrary(branch)
                : numberArbitrary(branch, type === 'integer');
        return result ? { ...result, recursive: false } : { unmatchedAt: path };
    }

    #combined(nodes: readonly SchemaNode[], path: string): Built | Unmatched {
        // Without duplicates: a schema reaching itself through `allOf` would otherwise get one
        // longer each time, and never find its own entry in the memo
        const byContent = new Map(nodes.map(node => [this.#index.keyOf(node), node]));
        const unique = byContent.values().toArray();
        const [first, ...rest] = unique;
        if (first === undefined) {
            return { arbitrary: anyValue, recursive: false };
        }
        return this.#build(rest.length === 0 ? first : { allOf: unique }, path);
    }

    #buildArray(branch: Branch, path: string): BuiltType | Unmatched {
        const { contains, maxContains, maxItems, minItems, uniqueItems } = branch;
        if (minItems > maxItems) {
            return { unmatchedAt: path };
        }
        // Past the first item that can't exist, no array can be longer
        const prefixNodes = mergePrefixes(branch.prefixItems);
        const prefix: Built[] = [];
        let blocked: Unmatched | null = null;
        for (const [index, nodes] of prefixNodes.entries()) {
            const built = this.#combined(nodes, `${path}/prefixItems/${index}`);
            if (isUnmatched(built)) {
                blocked = built;
                break;
            }
            prefix.push(built);
        }
        const itemsOutcome = blocked ?? this.#combined(branch.items, `${path}/items`);
        const items = isUnmatched(itemsOutcome) ? null : itemsOutcome;

        const unmatched = this.#unmatchedContains(branch, prefixNodes.slice(0, prefix.length), {
            blocked,
            path,
        });
        if (unmatched) {
            return unmatched;
        }
        if (isUnmatched(itemsOutcome) && minItems > prefix.length) {
            return itemsOutcome;
        }
        checkSize(Math.max(minItems, ...contains.map(({ minimum }) => minimum)), 'An array', path);
        // Items without enough different values for `minItems`, which `uniqueArray` would only
        // find out by generating
        if (
            uniqueItems &&
            items?.distinct !== undefined &&
            minItems - prefix.length > items.distinct
        ) {
            return { unmatchedAt: `${path}/uniqueItems` };
        }

        const plain: ArrayPlan = { held: [], leastPrefix: 0, prefix };
        const plans =
            contains.length === 0
                ? [plain]
                : this.#planContains(branch, prefixNodes, plain, blocked !== null, path);
        // Without a plan the validator finds the arrays that happen to fit: not every way to share
        // items between several `contains` is tried, so there may be some
        const chosen = this.#choose(
            (plans.length > 0 ? plans : [plain]).map(plan =>
                this.#buildArrayPlan(branch, plan, items, path)
            )
        )!;
        return {
            ...chosen,
            exact:
                plans.length > 0 &&
                maxContains === Number.POSITIVE_INFINITY &&
                contains.length <= 1 &&
                (!uniqueItems || (contains.length === 0 && prefix.length === 0)),
        };
    }

    /**
     * Why an array can't satisfy one of its `contains`: too few places for an item it matches.
     *
     * @param branch - constraints
     * @param prefixNodes - `prefixItems` schemas, up to the first item that can't exist
     * @param options - where the array stops
     * @param options.blocked - why no item can follow the prefix, if none can
     * @param options.path - path of the array schema
     * @returns why the schema matches nothing, or null when each `contains` alone can be satisfied
     */
    #unmatchedContains(
        { contains, items, maxItems }: Branch,
        prefixNodes: readonly (readonly SchemaNode[])[],
        { blocked, path }: { readonly blocked: Unmatched | null; readonly path: string }
    ): Unmatched | null {
        const containsPath = `${path}/contains`;
        for (const { minimum, node } of contains) {
            const own = this.#combined([node], containsPath);
            if (isUnmatched(own)) {
                return own;
            }
            const inPrefix = prefixNodes
                .slice(0, maxItems)
                .filter(nodes => !isUnmatched(this.#combined([node, ...nodes], containsPath)));
            const after = blocked ?? this.#combined([node, ...items], containsPath);
            const room = Math.max(0, maxItems - prefixNodes.length);
            if (inPrefix.length + (isUnmatched(after) ? 0 : room) < minimum) {
                return isUnmatched(after) && inPrefix.length === 0 && room > 0
                    ? after
                    : { unmatchedAt: path };
            }
        }
        return null;
    }

    /**
     * Ways to satisfy every `contains`, by items generated for it. Several share an item where one
     * can match them all, and don't where that leaves room. Both are after the prefix, and then
     * within it as far as it has places.
     *
     * @param branch - constraints
     * @param prefixNodes - `prefixItems` schemas
     * @param plain - the plan of an array without `contains`
     * @param isBlocked - whether no item can follow the prefix
     * @param path - path of the array schema
     * @returns plans that fit, which may be none
     */
    #planContains(
        { contains, items, maxItems }: Branch,
        prefixNodes: readonly (readonly SchemaNode[])[],
        plain: ArrayPlan,
        isBlocked: boolean,
        path: string
    ): readonly ArrayPlan[] {
        const containsPath = `${path}/contains`;
        const { length } = plain.prefix;

        const planAfter = (
            groups: readonly (readonly Contains[])[],
            plan: ArrayPlan
        ): readonly ArrayPlan[] => {
            const held: HeldItems[] = [];
            let total = length;
            for (const group of groups) {
                const built = this.#combined(
                    [...group.map(({ node }) => node), ...items],
                    containsPath
                );
                if (isUnmatched(built)) {
                    return [];
                }
                const count = Math.max(...group.map(({ minimum }) => minimum));
                held.push({ built, count });
                total += count;
            }
            if (held.length === 0) {
                return [plan];
            }
            return isBlocked || total > maxItems ? [] : [{ ...plan, held, leastPrefix: length }];
        };

        // Each with the first of those before it that one item can match as well
        const shared: Contains[][] = [];
        for (const each of contains) {
            const group = shared.find(
                others =>
                    !isUnmatched(
                        this.#combined(
                            [...others.map(({ node }) => node), each.node, ...items],
                            containsPath
                        )
                    )
            );
            if (group) {
                group.push(each);
            } else {
                shared.push([each]);
            }
        }

        // Prefix items, each also held to every `contains` it is taken for
        const places = prefixNodes.slice(0, Math.min(length, maxItems)).map(nodes => [...nodes]);
        const taken = new Map<number, Built>();
        const remaining: Contains[] = [];
        for (const { minimum, node } of contains) {
            let missing = minimum;
            for (const [index, nodes] of places.entries()) {
                const built = missing > 0 ? this.#combined([node, ...nodes], containsPath) : null;
                if (built === null || isUnmatched(built)) {
                    continue;
                }
                nodes.push(node);
                taken.set(index, built);
                missing--;
            }
            if (missing > 0) {
                remaining.push({ minimum: missing, node });
            }
        }

        return [
            ...planAfter(shared, plain),
            ...(shared.length < contains.length
                ? planAfter(
                      contains.map(each => [each]),
                      plain
                  )
                : []),
            ...(taken.size > 0
                ? planAfter(
                      remaining.map(each => [each]),
                      {
                          held: [],
                          leastPrefix: Math.max(...taken.keys()) + 1,
                          prefix: plain.prefix.map((built, index) => taken.get(index) ?? built),
                      }
                  )
                : []),
        ];
    }

    #buildArrayPlan(
        { maxItems, minItems, uniqueItems }: Branch,
        { held, leastPrefix, prefix }: ArrayPlan,
        items: Built | null,
        path: string
    ): Built {
        const heldCount = held.reduce((sum, { count }) => sum + count, 0);
        const restMin = Math.max(0, minItems - prefix.length - heldCount);
        const restMax = Math.max(0, maxItems - prefix.length - heldCount);
        const arrayConstraints = {
            depthIdentifier: this.#depthIdentifier,
            minLength: restMin,
            ...(restMax < Number.POSITIVE_INFINITY && { maxLength: restMax }),
        };
        let restArbitrary: fc.Arbitrary<unknown[]> = fc.constant([]);
        if (items) {
            const anyLength =
                uniqueItems && heldCount === 0 && prefix.length === 0
                    ? uniqueArray(
                          items.arbitrary,
                          { ...arrayConstraints, selector: canonicalJson },
                          `${path}/uniqueItems`
                      )
                    : fc.array(items.arbitrary, arrayConstraints);
            restArbitrary = items.recursive
                ? this.#limitDepth(
                      fc.array(items.arbitrary, { minLength: restMin, maxLength: restMin }),
                      anyLength
                  )
                : anyLength;
        }

        const shortest = Math.max(leastPrefix, minItems);
        const prefixArbitraries = prefix.map(built => built.arbitrary);
        // A tuple counts no depth, so recursion through a prefix item only stops where the prefix
        // is offered at its shortest first
        const prefixArbitrary = prefix.some(built => built.recursive)
            ? this.#limitDepth(
                  fc.tuple(...prefixArbitraries.slice(0, shortest)),
                  fc.tuple(...prefixArbitraries)
              )
            : fc.tuple(...prefixArbitraries);
        const heldArbitrary = fc.tuple(
            ...held.map(({ built, count }) =>
                fc.array(built.arbitrary, {
                    minLength: count,
                    maxLength: count,
                    depthIdentifier: this.#depthIdentifier,
                })
            )
        );

        return {
            arbitrary: fc
                .tuple(
                    prefixArbitrary,
                    restArbitrary,
                    heldArbitrary,
                    fc.nat({ max: prefix.length }),
                    fc.nat()
                )
                .map(([first, rest, kept, cut, rotation]) => {
                    // Nothing follows a prefix stopped short at the depth limit
                    const tail = first.length < prefix.length ? [] : [...rest, ...kept.flat()];
                    // Prefix items may stop short, down to the fewest needed, but not with anything
                    // after them
                    const head = tail.length > 0 ? first : first.slice(0, Math.max(cut, shortest));
                    const offset = tail.length > 0 ? rotation % tail.length : 0;
                    return [...head, ...tail.slice(offset), ...tail.slice(0, offset)].slice(
                        0,
                        maxItems
                    );
                }),
            recursive:
                prefix.some(built => built.recursive) ||
                (items?.recursive ?? false) ||
                held.some(({ built }) => built.recursive),
        };
    }

    /**
     * Check declared and required keys against `propertyNames`, which forbids those it rejects.
     *
     * @param propertyNames - `propertyNames` schemas
     * @param path - path of the object schema, for errors
     * @returns whether a key is allowed
     */
    #nameCheck(propertyNames: readonly SchemaNode[], path: string): (key: string) => boolean {
        return propertyNames.length === 0
            ? () => true
            : this.#params.validatorFor({ allOf: propertyNames }, `${path}/propertyNames`);
    }

    /**
     * Declared properties when `minProperties` or `maxProperties` bound how many optional ones
     * there can be: how many appear is chosen within the bounds first, then which.
     *
     * @param requiredEntries - required properties, always present
     * @param optionalEntries - optional properties
     * @param least - fewest optional properties, to reach `minProperties`
     * @param most - most optional properties, to stay within `maxProperties`
     * @param isRecursive - whether an optional property may not bottom out
     * @returns arbitrary of the present properties
     */
    #countedEntries<T>(
        requiredEntries: readonly fc.Arbitrary<T>[],
        optionalEntries: readonly fc.Arbitrary<T>[],
        least: number,
        most: number,
        isRecursive: boolean
    ): fc.Arbitrary<readonly T[]> {
        const some = (limit: number): fc.Arbitrary<readonly T[]> =>
            fc
                .subarray([...optionalEntries], { minLength: least, maxLength: limit })
                .chain(chosen => fc.tuple(...chosen));
        return fc
            .tuple(
                fc.tuple(...requiredEntries),
                isRecursive ? this.#limitDepth(some(least), some(most)) : some(most)
            )
            .map(([always, chosen]) => [...always, ...chosen]);
    }

    /**
     * Properties under keys the schema doesn't declare, each a different one.
     *
     * @param entry - source of properties
     * @param options - how many
     * @param options.least - fewest properties
     * @param options.most - most properties
     * @param options.isRecursive - whether a property may not bottom out
     * @param options.path - path of what limits the keys, for the error when there are too few
     * @returns arbitrary of the properties
     */
    #undeclaredEntries(
        entry: fc.Arbitrary<Entry>,
        {
            least,
            most,
            isRecursive,
            path,
        }: {
            readonly least: number;
            readonly most: number;
            readonly isRecursive: boolean;
            readonly path: string;
        }
    ): fc.Arbitrary<readonly Entry[]> {
        const some = (limit: number): fc.Arbitrary<readonly Entry[]> =>
            uniqueArray(
                entry,
                {
                    depthIdentifier: this.#depthIdentifier,
                    minLength: least,
                    ...(limit < Number.POSITIVE_INFINITY && { maxLength: limit }),
                    selector: ([key]) => key,
                },
                path
            );
        return isRecursive ? this.#limitDepth(some(least), some(most)) : some(most);
    }

    #buildObject(branch: Branch, path: string): BuiltType | Unmatched {
        const { maxProperties, minProperties, patternProperties, propertyNames, required } = branch;
        // Every required key is a different one, so they alone can be too many
        if (minProperties > maxProperties || required.size > maxProperties) {
            return { unmatchedAt: path };
        }
        checkSize(minProperties, 'An object', path);
        const additional = branch.additionalProperties;
        const compiledPatterns = patternProperties
            .entries()
            .map(([pattern, nodes]) => ({ regExp: new RegExp(pattern, 'u'), nodes }))
            .toArray();
        const patterns = compiledPatterns.map(({ regExp }) => regExp);

        const declaredEntries: {
            arbitrary: fc.Arbitrary<Entry>;
            isRequired: boolean;
            leadsBack: boolean;
        }[] = [];
        const known = new Set<string>();
        let isRecursive = false;
        let isOptionalRecursive = false;

        const isAllowedName = this.#nameCheck(propertyNames, path);
        const keys = new Set([...branch.properties.keys(), ...required]);
        for (const key of keys) {
            known.add(key);
            // Every matching pattern applies besides `properties`, and `additionalProperties` only
            // without either: https://json-schema.org/draft/2020-12/json-schema-core#section-10.3.2
            const matching = compiledPatterns
                .filter(({ regExp }) => regExp.test(key))
                .flatMap(({ nodes }) => nodes);
            const declared = [...(branch.properties.get(key) ?? []), ...matching];
            const nodes = branch.properties.has(key) || matching.length > 0 ? declared : additional;
            const built = isAllowedName(key)
                ? this.#combined(nodes, `${path}/properties/${key}`)
                : { unmatchedAt: `${path}/propertyNames` };
            const isRequired = required.has(key);
            if (isUnmatched(built)) {
                if (isRequired) {
                    return built;
                }
                continue;
            }
            isRecursive ||= built.recursive;
            isOptionalRecursive ||= built.recursive && !isRequired;
            declaredEntries.push({
                arbitrary: built.arbitrary.map(value => [key, value] as const),
                leadsBack: built.recursive,
                isRequired,
            });
        }
        const optionalEntries = declaredEntries
            .filter(({ isRequired }) => !isRequired)
            .map(({ arbitrary }) => arbitrary);

        const isOpen = additional.length === 0;
        const additionalOutcome = this.#combined(additional, `${path}/additionalProperties`);
        const additionalBuilt = isUnmatched(additionalOutcome) ? null : additionalOutcome;
        const extras: fc.Arbitrary<readonly Entry[]>[] = [];
        const roomForExtras = maxProperties - required.size;
        const neededOptional = Math.max(0, minProperties - required.size);
        const neededExtras = Math.max(0, neededOptional - optionalEntries.length);

        // Only strings can be keys, whatever `propertyNames` leaves open
        const keyOutcome = this.#combined(
            [{ type: 'string' }, ...propertyNames],
            `${path}/propertyNames`
        );
        const keyNodes = isUnmatched(keyOutcome) ? null : keyOutcome;
        const hasAdditional = additionalBuilt !== null && keyNodes !== null;
        if (additionalBuilt && keyNodes) {
            isRecursive ||= additionalBuilt.recursive;
            const dictionaryKey = filtered(
                keyNodes.arbitrary as fc.Arbitrary<string>,
                key => !known.has(key) && !isCoveredByPattern(patterns, key),
                `${path}/propertyNames`
            );
            const maxKeys = Math.max(
                0,
                Math.min(
                    roomForExtras,
                    isOpen ? Math.max(maxOpenProperties, neededExtras) : Number.POSITIVE_INFINITY
                )
            );
            extras.push(
                this.#undeclaredEntries(fc.tuple(dictionaryKey, additionalBuilt.arbitrary), {
                    least: neededExtras,
                    most: maxKeys,
                    isRecursive: additionalBuilt.recursive,
                    path: `${path}/propertyNames`,
                })
            );
        }

        const maxPatternKeys = Math.max(0, Math.min(maxOpenProperties, roomForExtras));
        const matching: { arbitrary: fc.Arbitrary<Entry>; recursive: boolean }[] = [];
        for (const [pattern, nodes] of patternProperties) {
            const built = this.#combined(nodes, `${path}/patternProperties/${pattern}`);
            const patternKeys = stringsMatching(pattern);
            if (!patternKeys || isUnmatched(built)) {
                continue;
            }
            isRecursive ||= built.recursive;
            matching.push({
                arbitrary: fc.tuple(patternKeys, built.arbitrary),
                recursive: built.recursive,
            });
        }
        const patternPath = `${path}/patternProperties`;
        if (hasAdditional || neededExtras === 0) {
            for (const { arbitrary, recursive } of matching) {
                extras.push(
                    this.#undeclaredEntries(arbitrary, {
                        least: 0,
                        most: maxPatternKeys,
                        isRecursive: recursive,
                        path: patternPath,
                    })
                );
            }
        } else if (matching.length > 0) {
            // Nothing else can make up `minProperties`, so all the patterns together do
            const entry = filtered(
                fc.oneof(...matching.map(({ arbitrary }) => arbitrary)),
                ([key]) => !known.has(key) && isAllowedName(key),
                patternPath
            );
            extras.push(
                this.#undeclaredEntries(entry, {
                    least: neededExtras,
                    most: Math.max(neededExtras, maxPatternKeys),
                    isRecursive: matching.some(({ recursive }) => recursive),
                    path: patternPath,
                })
            );
        }

        // Each optional property is otherwise present or not on its own, unless that could leave
        // too few or too many
        const declared =
            neededOptional > 0 || optionalEntries.length > roomForExtras
                ? this.#countedEntries(
                      declaredEntries
                          .filter(({ isRequired }) => isRequired)
                          .map(({ arbitrary }) => arbitrary),
                      optionalEntries,
                      Math.min(optionalEntries.length, neededOptional),
                      Math.min(optionalEntries.length, roomForExtras),
                      isOptionalRecursive
                  )
                : fc
                      .tuple(
                          ...declaredEntries.map(({ arbitrary, isRequired, leadsBack }) => {
                              if (isRequired) {
                                  return arbitrary;
                              }
                              // Only a property that leads back into the schema counts depth, and
                              // stops at the limit. Others would grow rarer with depth, and never
                              // appear past the limit
                              return fc.option(arbitrary, {
                                  nil: absent,
                                  ...(leadsBack && {
                                      maxDepth,
                                      depthIdentifier: this.#depthIdentifier,
                                  }),
                              });
                          })
                      )
                      .map(entries => entries.filter((entry): entry is Entry => entry !== absent));

        return {
            arbitrary: fc
                .tuple(
                    declared,
                    fc.tuple(...extras),
                    maxProperties < Number.POSITIVE_INFINITY ? fc.nat() : fc.constant(0)
                )
                .map(([present, others, rotation]) => {
                    // A declared property wins over a pattern matching its key
                    const presentKeys = new Set(present.map(([key]) => key));
                    const undeclared = new Map(others.flat());
                    let kept = undeclared
                        .entries()
                        .filter(([key]) => !presentKeys.has(key))
                        .toArray();
                    // Which undeclared keys make way when there are too many varies, like array items
                    const room = maxProperties - present.length;
                    if (kept.length > room) {
                        const offset = rotation % kept.length;
                        kept = [...kept.slice(offset), ...kept.slice(0, offset)].slice(0, room);
                    }
                    return Object.fromEntries([...kept, ...present]);
                }),
            // Undeclared keys come from `additionalProperties` alone, so they never collide
            exact:
                patternProperties.size === 0 &&
                propertyNames.length <= 1 &&
                (neededExtras === 0 || hasAdditional),
            recursive: isRecursive,
        };
    }
}
