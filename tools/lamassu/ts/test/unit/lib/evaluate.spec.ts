import type { CodeImplementation, CompiledResource, Node } from '#internal/lib/analyze.js';
import type { Condition, Operand } from '#internal/lib/document.js';
import type { Cause, Env, Partial } from '#internal/lib/evaluate.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { analyze } from '#internal/lib/analyze.js';
import { checkShape } from '#internal/lib/document.js';
import { LamassuCodeRuleError } from '#internal/lib/errors.js';
import { evaluate, isUnknown, isWaiting, unknownOf } from '#internal/lib/evaluate.js';

/**
 * Everything a condition in this suite can read, fully known.
 */
interface World {
    readonly row: {
        readonly s: string | null;
        readonly n: number | null;
        readonly t: number;
        readonly b: boolean;
        readonly tags: readonly string[] | null;
        readonly parentId: string | null;
    };
    readonly groups: readonly string[];
    readonly rank: number | null;
    readonly meta: { readonly x: string | null } | null;
    /**
     * `outside-scope` when the delegation's view is outside the principal's scope.
     */
    readonly visible: 'outside-scope' | boolean;
    readonly now: number;
    readonly subject: string | null;
}

type FactName = 'groups' | 'meta' | 'rank' | 'visible(item.parent, via parentId)';

const isChecked = (
    row: Readonly<Record<string, unknown>>,
    facts: Readonly<Record<string, unknown>>
): boolean => row.b === true && facts.rank !== null;

const compile = (
    condition: Condition,
    implementation: CodeImplementation = isChecked
): { node: Node; resource: CompiledResource } => {
    const policy = analyze(
        checkShape({
            lamassu: '0.3',
            subject: 'string',
            facts: [{ name: 'groups', type: 'set<string>' }],
            resources: {
                item: {
                    key: ['id'],
                    columns: {
                        id: 'string',
                        s: 'string?',
                        n: 'integer?',
                        t: 'timestamp',
                        b: 'boolean',
                        tags: 'set<string>?',
                        parentId: 'string?',
                    },
                    immutable: [],
                    facts: [
                        { name: 'rank', key: ['id'], type: 'integer?' },
                        {
                            name: 'meta',
                            key: ['id'],
                            type: { fields: { x: 'string?' }, nullable: true },
                        },
                    ],
                    code: [{ name: 'check', columns: ['b'], facts: ['rank'] }],
                    views: {
                        main: {
                            columns: ['id'],
                            allow: [{ name: 'rule', condition }],
                            deny: [],
                            boundary: [],
                        },
                        parent: { columns: ['id'], allow: [], deny: [], boundary: [] },
                    },
                },
            },
        }),
        { item: { check: implementation } }
    );
    const resource = policy.resources.get('item')!;
    return {
        node: (resource.views.get('main')?.allow[0] as { condition: Node }).condition,
        resource,
    };
};

const runtimeFact = (name: FactName, world: World): { value: RuntimeValue; raw: unknown } => {
    if (name === 'groups') {
        return { value: new Set(world.groups), raw: world.groups };
    }
    if (name === 'rank' || name === 'meta') {
        return { value: world[name], raw: world[name] };
    }
    return { value: world.visible, raw: world.visible };
};

const envOf = (
    resource: CompiledResource,
    world: World,
    available: ReadonlySet<string>,
    // eslint-disable-next-line unicorn/prefer-options-parameter -- Its last parameter is a Set, not options
    onCode: Env['onCode'] = () => {},
    unsourced: ReadonlySet<string> = new Set()
): Env => ({
    row: { ...world.row, id: 'r', tags: world.row.tags === null ? null : new Set(world.row.tags) },
    rawRow: { ...world.row, id: 'r' },
    now: world.now,
    subject: world.subject,
    fact: tier => {
        const name = (resource.tiers[tier - 1] as { name: FactName }).name;
        // As the gate does: what needs no load holds at every tier
        if (name.startsWith('visible') && world.visible === 'outside-scope') {
            return unknownOf(['outside-scope']);
        }
        if (unsourced.has(name)) {
            return unknownOf(['missing-source'], [tier]);
        }
        return available.has(name) ? runtimeFact(name, world) : undefined;
    },
    onCode,
});

/**
 * A value of the reference interpreter: true, false, or unknown with its causes and the facts without a source it read.
 */
type Ref = boolean | { readonly causes: ReadonlySet<Cause>; readonly missing: ReadonlySet<string> };

const unknownRef = (causes: readonly Cause[], missing: readonly string[] = []): Ref => ({
    causes: new Set(causes),
    missing: new Set(missing),
});
const isUnknownRef = (value: unknown): value is Exclude<Ref, boolean> =>
    typeof value === 'object' && value !== null && 'causes' in value;
const mergeRefs = (refs: readonly Exclude<Ref, boolean>[]): Ref =>
    unknownRef(
        refs.flatMap(ref => [...ref.causes]),
        refs.flatMap(ref => [...ref.missing])
    );

const valueIn = (world: World, operand: Operand, unsourced: ReadonlySet<string>): unknown => {
    if ('column' in operand) {
        return world.row[operand.column as keyof World['row']];
    }
    if ('fact' in operand) {
        if (unsourced.has(operand.fact)) {
            return unknownRef(['missing-source'], [operand.fact]);
        }
        const fact = world[operand.fact as 'groups' | 'meta' | 'rank'];
        return fact === null || operand.field === undefined ? fact : (fact as { x: unknown }).x;
    }
    if ('after' in operand) {
        return world.row[operand.after as keyof World['row']];
    }
    return 'context' in operand ? world[operand.context] : operand.literal;
};

/**
 * The reference interpreter: SPEC.md's value semantics, read straight off the document with every fact known (or
 * unknown, for a fact without a source): SQL's three-valued logic.
 *
 * @param condition - condition document
 * @param world - every value
 * @param unsourced - facts the gate has no source for
 * @returns true, false, or unknown with its causes
 */
const reference = (
    condition: Condition,
    world: World,
    unsourced: ReadonlySet<string> = new Set()
): Ref => {
    if ('and' in condition || 'or' in condition) {
        const isOr = 'or' in condition;
        const parts = (isOr ? condition.or : condition.and).map(part =>
            reference(part, world, unsourced)
        );
        if (parts.includes(isOr)) {
            return isOr;
        }
        const unknowns = parts.filter(part => isUnknownRef(part));
        return unknowns.length > 0 ? mergeRefs(unknowns) : !isOr;
    }
    if ('not' in condition) {
        const value = reference(condition.not, world, unsourced);
        return typeof value === 'boolean' ? !value : value;
    }
    if ('const' in condition) {
        return condition.const;
    }
    if ('isNull' in condition) {
        const value = valueIn(world, condition.isNull, unsourced);
        return isUnknownRef(value) ? value : value === null;
    }
    if ('visible' in condition) {
        if (world.visible === 'outside-scope') {
            return unknownRef(['outside-scope']);
        }
        const name = 'visible(item.parent, via parentId)';
        return unsourced.has(name) ? unknownRef(['missing-source'], [name]) : world.visible;
    }
    if ('code' in condition) {
        return unsourced.has('rank')
            ? unknownRef(['missing-source'], ['rank'])
            : world.row.b && world.rank !== null;
    }
    const [op, operands] = Object.entries(condition)[0]!;
    const values = [valueIn(world, operands[0], unsourced), valueIn(world, operands[1], unsourced)];
    const unknowns = values
        // eslint-disable-next-line sonarjs/function-return-type -- each operand's unknown value, or null when it has a value
        .map(value => {
            if (isUnknownRef(value)) {
                return value;
            }
            return value === null ? unknownRef(['null']) : null;
        })
        .filter(value => value !== null) as Exclude<Ref, boolean>[];
    if (unknowns.length > 0) {
        return mergeRefs(unknowns);
    }
    const [a, b] = values as [number, number];
    const comparisons: Record<string, () => boolean> = {
        eq: () => a === b,
        ne: () => a !== b,
        lt: () => a < b,
        le: () => a <= b,
        gt: () => a > b,
        ge: () => a >= b,
        in: () => (b as unknown as unknown[]).includes(a),
        intersects: () =>
            (a as unknown as unknown[]).some(item => (b as unknown as unknown[]).includes(item)),
    };
    return (comparisons[op] as () => boolean)();
};

/**
 * An evaluated value in the reference interpreter's form, naming missing facts rather than their tiers.
 *
 * @param value - what `evaluate` returned, not waiting
 * @param resource - the compiled resource, for tier names
 * @returns the same value as a `Ref`
 */
const asRef = (value: Partial, resource: CompiledResource): Ref =>
    isUnknown(value)
        ? unknownRef(
              [...value.causes],
              [...value.missing].map(tier => (resource.tiers[tier - 1] as { name: string }).name)
          )
        : (value as boolean);

const literal = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<Operand> =>
    arbitrary.map(value => ({ literal: value }) as Operand);
const strings = fc.oneof(
    fc.constant<Operand>({ column: 's' }),
    fc.constant<Operand>({ fact: 'meta', field: 'x' }),
    fc.constant<Operand>({ context: 'subject' }),
    literal(fc.constantFrom('a', 'b'))
);
const integers = fc.oneof(
    fc.constant<Operand>({ column: 'n' }),
    fc.constant<Operand>({ fact: 'rank' }),
    literal(fc.integer({ min: 0, max: 2 }))
);
const timestamps = fc.oneof(
    fc.constant<Operand>({ column: 't' }),
    fc.constant<Operand>({ context: 'now' }),
    literal(fc.integer({ min: 0, max: 2 }))
);
const booleans = fc.oneof(fc.constant<Operand>({ column: 'b' }), literal(fc.boolean()));
const sets = fc.oneof(
    fc.constant<Operand>({ column: 'tags' }),
    fc.constant<Operand>({ fact: 'groups' }),
    literal(fc.subarray(['a', 'b']))
);
const nullables = fc.constantFrom<Operand>(
    { column: 's' },
    { column: 'n' },
    { column: 'tags' },
    { column: 'parentId' },
    { fact: 'rank' },
    { fact: 'meta' },
    { fact: 'meta', field: 'x' },
    { context: 'subject' }
);
const pairOf = (arbitrary: fc.Arbitrary<Operand>): fc.Arbitrary<[Operand, Operand]> =>
    fc.tuple(arbitrary, arbitrary);

const conditions = fc.letrec<{ condition: Condition }>(tie => ({
    condition: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        fc.oneof(
            fc
                .constantFrom<'eq' | 'ne'>('eq', 'ne')
                .chain(op =>
                    fc
                        .oneof(
                            pairOf(strings),
                            pairOf(integers),
                            pairOf(timestamps),
                            pairOf(booleans)
                        )
                        .map(operands => ({ [op]: operands }) as unknown as Condition)
                ),
            fc
                .constantFrom<'ge' | 'gt' | 'le' | 'lt'>('lt', 'le', 'gt', 'ge')
                .chain(op =>
                    fc
                        .oneof(pairOf(integers), pairOf(timestamps))
                        .map(operands => ({ [op]: operands }) as unknown as Condition)
                ),
            fc.tuple(strings, sets).map(operands => ({ in: operands })),
            pairOf(sets).map(operands => ({ intersects: operands })),
            nullables.map(operand => ({ isNull: operand })),
            fc.constant<Condition>({ visible: { view: 'item.parent', via: ['parentId'] } }),
            fc.constant<Condition>({ code: 'check' }),
            fc.boolean().map(value => ({ const: value }))
        ),
        fc.array(tie('condition'), { minLength: 1, maxLength: 3 }).map(parts => ({ and: parts })),
        fc.array(tie('condition'), { minLength: 1, maxLength: 3 }).map(parts => ({ or: parts })),
        tie('condition').map(part => ({ not: part }))
    ),
})).condition;

const maybe = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | null> =>
    fc.option(arbitrary, { nil: null });
const worlds: fc.Arbitrary<World> = fc.record({
    row: fc.record({
        s: maybe(fc.constantFrom('a', 'b')),
        n: maybe(fc.integer({ min: 0, max: 2 })),
        t: fc.integer({ min: 0, max: 2 }),
        b: fc.boolean(),
        tags: maybe(fc.subarray(['a', 'b'])),
        parentId: maybe(fc.constant('p')),
    }),
    groups: fc.subarray(['a', 'b']),
    rank: maybe(fc.integer({ min: 0, max: 2 })),
    meta: maybe(fc.record({ x: maybe(fc.constantFrom('a', 'b')) })),
    visible: fc.constantFrom<World['visible']>(true, false, 'outside-scope'),
    now: fc.integer({ min: 0, max: 2 }),
    subject: maybe(fc.constantFrom('a', 'b')),
});
const everyFact: readonly FactName[] = [
    'groups',
    'rank',
    'meta',
    'visible(item.parent, via parentId)',
];

suite('evaluate', () => {
    test('Agrees with the reference interpreter once every fact is known', () => {
        fc.assert(
            fc.property(conditions, worlds, (condition, world) => {
                const { node, resource } = compile(condition);
                expect(
                    asRef(evaluate(node, envOf(resource, world, new Set(everyFact))), resource)
                ).to.deep.equal(reference(condition, world));
            }),
            { numRuns: 1000, seed: 20_261_314 }
        );
    });

    test('Decides early only when the facts still to load cannot change the answer', () => {
        fc.assert(
            fc.property(
                conditions,
                worlds,
                fc.subarray([...everyFact]),
                fc.subarray([...everyFact]),
                (condition, world, available, unsourced) => {
                    const { node, resource } = compile(condition);
                    const partial: Partial = evaluate(
                        node,
                        envOf(resource, world, new Set(available), () => {}, new Set(unsourced))
                    );
                    if (isWaiting(partial)) {
                        expect(partial.deps.size).to.be.greaterThan(0);
                        for (const tier of partial.deps) {
                            const name = (resource.tiers[tier - 1] as { name: FactName }).name;
                            expect(available).not.to.include(name);
                            expect(unsourced).not.to.include(name);
                        }
                    } else {
                        expect(asRef(partial, resource)).to.deep.equal(
                            reference(condition, world, new Set(unsourced))
                        );
                    }
                }
            ),
            { numRuns: 1000, seed: 20_261_315 }
        );
    });

    const world: World = {
        row: { s: null, n: null, t: 0, b: true, tags: ['a'], parentId: null },
        groups: [],
        rank: 1,
        meta: null,
        visible: false,
        now: 0,
        subject: null,
    };

    test('Runs a code rule with the raw values it declares, once its facts are known', () => {
        const calls: unknown[] = [];
        const { node, resource } = compile({ code: 'check' }, (row, facts, context) => {
            calls.push([row, facts, context]);
            return true;
        });
        const ran: string[] = [];
        expect(
            evaluate(
                node,
                envOf(resource, world, new Set(), code => {
                    ran.push(code.name);
                })
            )
        ).to.deep.equal({
            deps: new Set([1]),
        });
        expect(calls).to.deep.equal([]);
        expect(
            evaluate(
                node,
                envOf(resource, world, new Set(), () => {}, new Set(['rank']))
            )
        ).to.deep.equal(unknownOf(['missing-source'], [1]));
        expect(calls).to.deep.equal([]);
        expect(
            evaluate(
                node,
                envOf(resource, world, new Set(['rank']), code => {
                    ran.push(code.name);
                })
            )
        ).to.equal(true);
        expect(calls).to.deep.equal([[{ b: true }, { rank: 1 }, { now: 0, subject: null }]]);
        expect(ran).to.deep.equal(['check']);
    });

    test('Refuses a code rule that returns something other than a boolean', () => {
        const { node, resource } = compile(
            { code: 'check' },
            () => Promise.resolve(true) as unknown as boolean
        );
        expect(() => evaluate(node, envOf(resource, world, new Set(['rank'])))).to.throw(
            LamassuCodeRuleError,
            'Code rule item.check: returned object, not a boolean (code rules are synchronous)'
        );
    });

    test('A null operand makes a comparison unknown before the other side loads', () => {
        const { node, resource } = compile({ eq: [{ column: 's' }, { fact: 'meta', field: 'x' }] });
        expect(evaluate(node, envOf(resource, world, new Set()))).to.deep.equal(
            unknownOf(['null'])
        );
    });

    test('Waits on the other side of a comparison with an unknown side, to report its causes too', () => {
        const { node, resource } = compile({
            in: [{ fact: 'meta', field: 'x' }, { fact: 'groups' }],
        });
        const unsourced = new Set(['groups']);
        expect(
            evaluate(
                node,
                envOf(resource, world, new Set(), () => {}, unsourced)
            )
        ).to.deep.equal({ deps: new Set([2]) });
        expect(
            evaluate(
                node,
                envOf(resource, world, new Set(['meta']), () => {}, unsourced)
            )
        ).to.deep.equal(unknownOf(['missing-source', 'null'], [1]));
    });

    test('Waits on every fact both sides of a comparison read', () => {
        const { node, resource } = compile({
            in: [{ fact: 'meta', field: 'x' }, { fact: 'groups' }],
        });
        expect(evaluate(node, envOf(resource, world, new Set()))).to.deep.equal({
            deps: new Set([1, 2]),
        });
    });
});
