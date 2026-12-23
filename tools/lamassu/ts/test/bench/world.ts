import type { TypesOfPolicy } from '#internal/lib/builder.js';
import type { CandidateFetcher, Gate, Sources } from '#internal/lib/policy.js';
import { buildPolicy } from '#internal/lib/builder.js';
import { createGate } from '#internal/lib/policy.js';

// The same policy, rows and loaders as the Go benchmark (tools/lamassu/go/bench_test.go), so the two languages'
// numbers compare.

/**
 * Documents seen by their owner, through a folder of one of the subject's teams, or when shared, and hidden by a hold:
 * so most rows reach a row fact, a related row and a deny fact. Only the owner may retitle one.
 */
export const benchPolicy = buildPolicy(
    {
        subject: 'string',
        facts: { teams: 'set<string>' },
        resources: {
            folder: {
                key: 'id',
                columns: { id: 'string', team: 'string' },
                views: { card: ['id'] },
            },
            doc: {
                key: 'id',
                columns: { id: 'string', folder: 'string', owner: 'string', title: 'string' },
                facts: {
                    shared: { key: 'id', type: 'set<string>' },
                    hold: { key: 'id', type: 'boolean' },
                },
                views: { card: ['id', 'title'] },
            },
        },
    },
    {
        folder: $ => ({
            views: { card: { allow: [$.rule('team', $.in($.col('team'), $.fact('teams')))] } },
        }),
        doc: $ => {
            const owner = $.rule('owner', $.eq($.col('owner'), $.subject()));
            const onlyOwner = { allow: [owner] };
            return {
                views: {
                    card: {
                        allow: [
                            owner,
                            $.rule('folder', $.visible('folder.card', ['folder'])),
                            $.rule('shared', $.in($.subject(), $.fact('shared'))),
                        ],
                        deny: [$.rule('hold', $.is($.fact('hold')))],
                    },
                },
                writes: {
                    target: 'card',
                    references: {},
                    groups: { text: { columns: ['title', 'folder', 'owner'], rules: onlyOwner } },
                    create: { rules: onlyOwner, after: { keepsVisible: 'card' } },
                    update: { allow: [$.rule('any', $.constant(true))] },
                    delete: onlyOwner,
                    ops: { retitle: { groups: ['text'], after: { keepsVisible: 'card' } } },
                },
            };
        },
    }
);

export type BenchTypes = TypesOfPolicy<typeof benchPolicy>;

export interface Doc {
    readonly id: string;
    readonly folder: string;
    readonly owner: string;
    readonly title: string;
}

/**
 * `n` documents: every tenth is ada's, and the rest are bob's, in one of 50 folders (half of them of ada's team) or,
 * when hidden, all in folder `f1`, which she can't see.
 *
 * @param n - how many
 * @param isHidden - whether to put them all in `f1`
 * @returns the documents, in key order
 */
export const benchDocs = (n: number, isHidden: boolean): Doc[] =>
    Array.from({ length: n }, (_, index) => ({
        id: `d${String(index).padStart(7, '0')}`,
        folder: `f${isHidden ? 1 : index % 50}`,
        owner: index % 10 === 0 ? 'ada' : 'bob',
        title: 't',
    }));

/**
 * Loaders that answer from memory with plain functions, so the numbers are the gate's own cost (`memorySources` logs
 * every call). Folders with an even number are of team `even`, which is ada's.
 *
 * @param docs - the documents the doc loader answers with
 * @returns sources for `createGate`
 */
export const benchSources = (docs: readonly Doc[]): Sources<BenchTypes> => {
    const byId = new Map(docs.map(doc => [doc.id, doc]));
    return {
        facts: { teams: () => ['even'] },
        resources: {
            folder: {
                load: keys =>
                    keys.map(({ id }) => ({
                        id,
                        team: Number(id.at(-1)) % 2 === 0 ? 'even' : 'odd',
                    })),
            },
            doc: {
                load: keys => keys.map(({ id }) => byId.get(id) ?? null),
                facts: {
                    shared: keys => keys.map(key => ({ key, value: [] })),
                    hold: keys => keys.map(key => ({ key, value: false })),
                },
            },
        },
    };
};

/**
 * A new gate for ada, as each request makes one.
 *
 * @param sources - from `benchSources`
 * @returns a gate of `benchPolicy`, at a fixed `now`, that audits nothing
 */
export const benchGate = (sources: Sources<BenchTypes>): Gate<BenchTypes> =>
    createGate(benchPolicy, {
        principal: { kind: 'user', id: 'ada' },
        now: 1,
        audit: () => {},
        sources,
    });

/**
 * A fetcher over documents in key order: the `limit` rows after the request's `after`.
 *
 * @param docs - the documents, in key order
 * @returns a fetcher for `page` and `countVisible`
 */
export const benchFetcher = (docs: readonly Doc[]): CandidateFetcher<BenchTypes, 'doc', Doc> => {
    const position = new Map(docs.map((doc, index) => [doc.id, index]));
    return ({ after, limit }) => {
        const start = after === null ? 0 : position.get(after.id)! + 1;
        return docs.slice(start, start + limit);
    };
};
