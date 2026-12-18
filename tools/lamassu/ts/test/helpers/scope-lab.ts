import type { CodeImplementations } from '#internal/lib/analyze.js';
import type {
    Condition,
    PolicyDocument,
    RuleDocument,
    ViewDocument,
} from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';
import * as fc from 'fast-check';

/**
 * Random policies and worlds for scope derivation, over a schema with what the example domain lacks: set columns,
 * a nullable fact key, correlated record and boolean facts, a relational set compared with columns, an opaque fact,
 * a code rule, and delegations to the same resource (by key, and by a parent column).
 */

/**
 * Comparisons of times: a column against a value, now, a viewer fact, a row fact's field and another column, either
 * way round.
 */
export const scopeLabTimeLeaves: readonly Condition[] = [
    { gt: [{ column: 'seenAt' }, { context: 'now' }] },
    { le: [{ column: 'seenAt' }, { literal: 1_800_000_000_000 }] },
    { eq: [{ column: 'dueAt' }, { literal: 1 }] },
    { ne: [{ column: 'dueAt' }, { context: 'now' }] },
    { lt: [{ context: 'now' }, { column: 'dueAt' }] },
    { ge: [{ column: 'dueAt' }, { fact: 'since' }] },
    { lt: [{ column: 'seenAt' }, { column: 'dueAt' }] },
    { eq: [{ column: 'seenAt' }, { column: 'dueAt' }] },
    { le: [{ fact: 'grant', field: 'until' }, { column: 'seenAt' }] },
];

const leaves: readonly Condition[] = [
    { in: [{ column: 'kind' }, { fact: 'kinds' }] },
    { in: [{ literal: 'a' }, { column: 'tags' }] },
    { in: [{ column: 'kind' }, { column: 'tags' }] },
    { intersects: [{ column: 'tags' }, { fact: 'kinds' }] },
    { intersects: [{ fact: 'labels' }, { column: 'tags' }] },
    { in: [{ column: 'kind' }, { fact: 'labels' }] },
    { intersects: [{ fact: 'labels' }, { fact: 'kinds' }] },
    { intersects: [{ fact: 'labels' }, { fact: 'labels' }] },
    {
        eq: [
            { fact: 'grant', field: 'level' },
            { fact: 'grant', field: 'level' },
        ],
    },
    { in: [{ literal: 'x' }, { fact: 'labels' }] },
    { intersects: [{ literal: [] }, { fact: 'labels' }] },
    { isNull: { fact: 'grant' } },
    { gt: [{ fact: 'grant', field: 'until' }, { context: 'now' }] },
    { isNull: { fact: 'grant', field: 'until' } },
    { eq: [{ fact: 'grant', field: 'level' }, { column: 'level' }] },
    { le: [{ column: 'level' }, { fact: 'maxLevel' }] },
    { eq: [{ fact: 'pinned' }, { literal: true }] },
    { eq: [{ fact: 'pinned' }, { column: 'flag' }] },
    { eq: [{ fact: 'byOwner' }, { literal: true }] },
    { in: [{ literal: 'x' }, { fact: 'opaque' }] },
    { intersects: [{ fact: 'labels' }, { fact: 'opaque' }] },
    { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
    { isNull: { column: 'level' } },
    { eq: [{ fact: 'clearance' }, { literal: true }] },
    { ne: [{ column: 'kind' }, { literal: 'b' }] },
    { code: 'even' },
    { code: 'cleared' },
    { ge: [{ column: 'level' }, { fact: 'profile', field: 'level' }] },
    { in: [{ literal: 'a' }, { fact: 'notes' }] },
    { intersects: [{ fact: 'notes' }, { fact: 'kinds' }] },
    { in: [{ column: 'level' }, { literal: [10, 2, 1] }] },
    { in: [{ context: 'subject' }, { fact: 'members' }] },
    { eq: [{ fact: 'pinned' }, { fact: 'byOwner' }] },
    { isNull: { fact: 'maxLevel' } },
    ...scopeLabTimeLeaves,
];

const delegations: readonly Condition[] = [
    { visible: { view: 'item.base', via: ['id'] } },
    { visible: { view: 'item.base', via: ['parentId'] } },
];

const condition = (pool: readonly Condition[]): fc.Arbitrary<Condition> =>
    fc.letrec<{ node: Condition }>(tie => ({
        node: fc.oneof(
            { depthSize: 'small', withCrossShrink: true },
            { weight: 4, arbitrary: fc.constantFrom(...pool) },
            { weight: 1, arbitrary: fc.record({ not: tie('node') }) },
            {
                weight: 1,
                arbitrary: fc.record({
                    and: fc.array(tie('node'), { minLength: 1, maxLength: 3 }),
                }),
            },
            {
                weight: 1,
                arbitrary: fc.record({ or: fc.array(tie('node'), { minLength: 1, maxLength: 3 }) }),
            }
        ),
    })).node;

const rules = (
    prefix: string,
    pool: readonly Condition[],
    max: number
): fc.Arbitrary<RuleDocument[]> =>
    fc
        .array(condition(pool), { maxLength: max })
        .map(conditions =>
            conditions.map((cond, index) => ({ name: `${prefix}${index}`, condition: cond }))
        );

const view = (columns: readonly string[], pool: readonly Condition[]) =>
    fc.record({
        columns: fc.constant(columns),
        allow: rules('allow', pool, 3),
        deny: rules('deny', pool, 2),
        boundary: rules('boundary', pool, 2),
    });

/**
 * The scope lab's policy, with the given views.
 *
 * @param views - its two views, `base` and `full`
 * @param views.base - a view of `id`, `kind` and `seenAt`
 * @param views.full - a view of `id`, `level`, `flag` and `dueAt`
 * @returns the policy document
 */
export const scopeLabDocument = (views: {
    readonly base: ViewDocument;
    readonly full: ViewDocument;
}): PolicyDocument => ({
    lamassu: '0.3',
    subject: 'integer',
    facts: [
        { name: 'kinds', type: 'set<string>' },
        { name: 'maxLevel', type: 'integer?' },
        { name: 'clearance', type: 'boolean' },
        { name: 'profile', type: { fields: { level: 'integer?' }, nullable: true } },
        { name: 'since', type: 'timestamp?' },
    ],
    resources: {
        item: {
            key: ['id'],
            columns: {
                id: 'integer',
                kind: 'string?',
                tags: 'set<string>?',
                level: 'integer?',
                flag: 'boolean?',
                ownerId: 'integer?',
                parentId: 'integer?',
                seenAt: 'timestamp?',
                dueAt: 'timestamp?',
            },
            immutable: [],
            facts: [
                { name: 'labels', key: ['id'], type: 'set<string>', relation: 'key' },
                {
                    name: 'grant',
                    key: ['id'],
                    type: {
                        fields: { until: 'timestamp?', level: 'integer?' },
                        nullable: true,
                    },
                    relation: 'keyAndSubject',
                },
                { name: 'pinned', key: ['id'], type: 'boolean', relation: 'key' },
                { name: 'byOwner', key: ['ownerId'], type: 'boolean', relation: 'key' },
                { name: 'opaque', key: ['id'], type: 'set<string>' },
                { name: 'members', key: ['id'], type: 'set<integer>', relation: 'key' },
                {
                    name: 'notes',
                    key: ['ownerId'],
                    type: 'set<string>',
                    relation: 'keyAndSubject',
                },
            ],
            code: [
                { name: 'even', columns: ['id'], facts: [] },
                { name: 'cleared', columns: [], facts: ['clearance', 'pinned'] },
            ],
            views,
        },
    },
});

/**
 * Random policies over the scope lab's schema.
 */
export const scopeLabPolicy: fc.Arbitrary<PolicyDocument> = fc
    .record({
        base: view(['id', 'kind', 'seenAt'], leaves),
        // Delegations three times over, so a fair share of policies delegate
        full: view(
            ['id', 'level', 'flag', 'dueAt'],
            [...leaves, ...delegations, ...delegations, ...delegations]
        ),
    })
    .map(views => scopeLabDocument(views));

/**
 * The lab's code rules, as the test vectors' `even` and `fact` behaviors (SPEC.md section 11), so the vectors can hold
 * lab policies: `even` for an even id, `cleared` when its first fact, `clearance`, is true (it reads `pinned` too).
 */
export const scopeLabCode: CodeImplementations = {
    item: {
        even: row => Number.isSafeInteger(row.id) && (row.id as number) % 2 === 0,
        cleared: (_row, facts) => facts.clearance === true,
    },
};

const ids = [1, 2, 3, 4] as const;

/**
 * The times of the scope lab, in epoch milliseconds: around the epoch, on either side, and in 2027, where a time's
 * milliseconds as seconds (`m / 1000.0`) are no longer exact in floating point.
 */
export const scopeLabTimes = [-2, -1, 0, 1, 2, 3, 4, 1_800_000_000_000, 1_800_000_000_001] as const;
const time = fc.constantFrom(...scopeLabTimes);
const maybe = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | null> =>
    fc.option(arbitrary, { nil: null });
// In any order: a set's order is not its value, and a scope writes it sorted
const strings = fc.shuffledSubarray(['a', 'b', 'x']);

/**
 * A random world of the scope lab: rows, each fact's value per key (each fact with no source one time in eight), and
 * whether the item rows have a loader.
 */
export const scopeLabWorld: fc.Arbitrary<{
    readonly world: MemoryWorld;
    readonly rows: readonly Record<string, unknown>[];
}> = fc
    .record({
        rows: fc.tuple(
            ...ids.map(id =>
                fc.record({
                    id: fc.constant(id),
                    kind: maybe(fc.constantFrom('a', 'b', 'x')),
                    tags: maybe(strings),
                    level: maybe(fc.integer({ min: 0, max: 2 })),
                    flag: maybe(fc.boolean()),
                    ownerId: maybe(fc.integer({ min: 1, max: 2 })),
                    parentId: maybe(fc.integer({ min: 1, max: 5 })),
                    seenAt: maybe(time),
                    dueAt: maybe(time),
                })
            )
        ),
        kinds: fc.option(strings, { nil: undefined, freq: 8 }),
        maxLevel: fc.option(maybe(fc.integer({ min: 0, max: 2 })), { nil: undefined, freq: 8 }),
        clearance: fc.option(fc.boolean(), { nil: undefined, freq: 8 }),
        profile: fc.option(maybe(fc.record({ level: maybe(fc.integer({ min: 0, max: 2 })) })), {
            nil: undefined,
            freq: 8,
        }),
        since: fc.option(maybe(time), { nil: undefined, freq: 8 }),
        labels: fc.option(fc.tuple(...ids.map(() => strings)), { nil: undefined, freq: 8 }),
        grant: fc.option(
            fc.tuple(
                ...ids.map(() =>
                    maybe(
                        fc.record({
                            until: maybe(time),
                            level: maybe(fc.integer({ min: 0, max: 2 })),
                        })
                    )
                )
            ),
            { nil: undefined, freq: 8 }
        ),
        pinned: fc.option(fc.tuple(...ids.map(() => fc.boolean())), { nil: undefined, freq: 8 }),
        byOwner: fc.option(fc.tuple(fc.boolean(), fc.boolean()), { nil: undefined, freq: 8 }),
        notes: fc.option(fc.tuple(strings, strings), { nil: undefined, freq: 8 }),
        members: fc.option(fc.tuple(...ids.map(() => fc.subarray([1, 2, 3]))), {
            nil: undefined,
            freq: 8,
        }),
        opaque: fc.option(fc.tuple(...ids.map(() => strings)), { nil: undefined, freq: 8 }),
        isLoaded: fc.boolean(),
    })
    .map(({ rows, isLoaded, ...facts }) => {
        const viewer: Record<string, unknown> = {};
        for (const name of ['kinds', 'maxLevel', 'clearance', 'profile', 'since'] as const) {
            if (facts[name] !== undefined) {
                viewer[name] = facts[name];
            }
        }
        const rowFacts: Record<string, { key: Record<string, unknown>; value: unknown }[]> = {};
        for (const name of ['labels', 'grant', 'pinned', 'opaque', 'members'] as const) {
            const values = facts[name];
            if (values !== undefined) {
                rowFacts[name] = ids.map((id, index) => ({ key: { id }, value: values[index] }));
            }
        }
        for (const name of ['byOwner', 'notes'] as const) {
            const values = facts[name];
            if (values !== undefined) {
                rowFacts[name] = values.map((value, index) => ({
                    key: { ownerId: index + 1 },
                    value,
                }));
            }
        }
        return {
            rows,
            world: {
                facts: viewer,
                resources: { item: { ...(isLoaded && { rows }), facts: rowFacts } },
            },
        };
    });

/**
 * A random principal of the scope lab, its scope any subset of the views.
 */
export const scopeLabPrincipal: fc.Arbitrary<Principal> = fc.oneof(
    fc.record({ kind: fc.constant('user' as const), id: fc.integer({ min: 1, max: 2 }) }),
    fc.record({
        kind: fc.constant('delegated' as const),
        user: fc.integer({ min: 1, max: 2 }),
        agent: fc.constant('agent'),
        scope: fc.subarray(['item.base', 'item.full']),
    }),
    fc.record({
        kind: fc.constant('service' as const),
        name: fc.constant('mailer'),
        about: fc.integer({ min: 1, max: 2 }),
        scope: fc.subarray(['item.base', 'item.full']),
    }),
    fc.record({
        kind: fc.constant('unbounded-service' as const),
        name: fc.constant('indexer'),
        reason: fc.constant('reindex'),
        scope: fc.subarray(['item.base', 'item.full']),
    })
);
