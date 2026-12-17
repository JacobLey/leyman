import type { CustomTypesConfig, Pool } from 'pg';
import type { DocumentRow, DocumentsPolicy } from '@leyman/demo-lamassu-documents';
import type { CandidateFetcher, Sources } from 'lamassu';
import { performance } from 'node:perf_hooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import { types } from 'pg';
import {
    createCursorSeal,
    createDrizzleDocuments,
    createPgDocuments,
    documentsPolicy,
    newestFirst,
} from '@leyman/demo-lamassu-documents';
import { createGate, unchecked } from 'lamassu';

/**
 * A way to list documents: the sources the gate reads, and the fetcher it pages with, in key order or newest first.
 */
export type Lister = {
    readonly name: string;
    readonly sources: Sources<DocumentsPolicy>;
} & (
    | {
          readonly order: null;
          readonly fetch: CandidateFetcher<DocumentsPolicy, 'document', DocumentRow>;
      }
    | {
          readonly order: typeof newestFirst;
          readonly fetch: CandidateFetcher<
              DocumentsPolicy,
              'document',
              DocumentRow,
              typeof newestFirst
          >;
      }
);

/**
 * What one lister did for one persona, over every measured walk.
 */
export interface Measurement {
    readonly persona: string;
    readonly lister: string;
    /**
     * Pages and visible rows in one walk, the same in each.
     */
    readonly pages: number;
    readonly rows: number;
    readonly queriesPerPage: number;
    readonly p50: number;
    readonly p95: number;
    /**
     * The visible document ids of one walk, to compare listers by.
     */
    readonly ids: readonly number[];
}

/**
 * Counts every query sent through a pool, from the data modules and the bench's own fetcher alike.
 *
 * @param pool - the pool, whose `query` is wrapped in place
 * @returns how many queries it has sent so far
 */
export const countQueries = (pool: Pool): (() => number) => {
    let sent = 0;
    const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
    pool.query = ((...args: unknown[]) => {
        sent++;
        return query(...args);
    }) as Pool['query'];
    return () => sent;
};

const readBigintAsNumber: CustomTypesConfig = {
    getTypeParser: (id, format) => {
        const parser: unknown =
            id === types.builtins.INT8 ? Number : types.getTypeParser(id, format);
        return parser;
    },
};

/**
 * The listers the bench compares, on one pool: each data module's fetcher, a baseline that ignores the scope and reads
 * every document in key order, with the pg module's sources, and each data module's newest-first fetcher.
 *
 * @param pool - a pool on the database to list from, counted
 * @returns a name, sources, order and fetcher for each
 */
export const listers = (pool: Pool): readonly Lister[] => {
    const pg = createPgDocuments(pool);
    const orm = createDrizzleDocuments(drizzle({ client: pool }));
    return [
        {
            name: 'pg (translator page)',
            sources: pg.sources,
            order: null,
            fetch: pg.fetchDocuments,
        },
        {
            name: 'Drizzle (translator where)',
            sources: orm.sources,
            order: null,
            fetch: orm.fetchDocuments,
        },
        {
            name: 'baseline (no scope)',
            sources: pg.sources,
            order: null,
            fetch: async ({ after, limit }) => {
                const { rows } = await pool.query<DocumentRow>({
                    text: `SELECT id, workspace_id AS "workspaceId", org_id AS "orgId", recipient_org_id AS "recipientOrgId",
                        folder_id AS "folderId", created_by AS "createdBy", created_at AS "createdAt",
                        archived_at AS "archivedAt", title
                        FROM documents WHERE id > $1 ORDER BY id LIMIT $2`,
                    values: [after?.id ?? 0, limit],
                    types: readBigintAsNumber,
                });
                return unchecked(rows);
            },
        },
        {
            name: 'pg, newest first',
            sources: pg.sources,
            order: newestFirst,
            fetch: pg.fetchNewest,
        },
        {
            name: 'Drizzle, newest first',
            sources: orm.sources,
            order: newestFirst,
            fetch: orm.fetchNewest,
        },
    ];
};

/**
 * The value at a percentile of sorted samples, by nearest rank.
 *
 * @param sorted - samples in ascending order
 * @param percent - the percentile, 0 to 100
 * @returns the sample at it
 */
const percentile = (sorted: readonly number[], percent: number): number =>
    sorted[Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1)]!;

/**
 * Walks a persona's documents through `gate.page`, a page per request, so each page makes its own gate and loads the
 * viewer facts again.
 *
 * @param options - what to walk
 * @param options.lister - the sources and fetcher
 * @param options.subject - the persona
 * @param options.now - the gate's `now`
 * @param options.queries - the pool's query count
 * @param options.limit - rows per page
 * @param options.maxFetches - fetches per page at most
 * @param options.maxPages - pages at most
 * @returns each page's time, queries and visible ids
 */
const walk = async ({
    lister,
    subject,
    now,
    queries,
    limit,
    maxFetches,
    maxPages,
}: {
    readonly lister: Lister;
    readonly subject: number;
    readonly now: number;
    readonly queries: () => number;
    readonly limit: number;
    readonly maxFetches: number;
    readonly maxPages: number;
}): Promise<{ readonly ms: number; readonly queries: number; readonly ids: number[] }[]> => {
    const pages: { readonly ms: number; readonly queries: number; readonly ids: number[] }[] = [];
    // Sealed as the app would, so a page's time includes it
    const cursor = createCursorSeal(Uint8Array.from({ length: 32 }, () => 1));
    let after: string | null = null;
    while (pages.length < maxPages) {
        const sent = queries();
        const start = performance.now();
        // A gate per page, as a request per page makes one
        const gate = createGate(documentsPolicy, {
            now,
            principal: { kind: 'user', id: subject },
            audit: () => {},
            sources: lister.sources,
        });
        const {
            visible,
            nextCursor,
        }: {
            readonly visible: readonly { readonly id: number }[];
            readonly nextCursor: string | null;
        } = await (lister.order === null
            ? gate.page('document', {
                  views: ['envelope'],
                  fetch: lister.fetch,
                  cursor,
                  after,
                  limit,
                  maxFetches,
              })
            : gate.page('document', {
                  views: ['envelope'],
                  order: lister.order,
                  fetch: lister.fetch,
                  cursor,
                  after,
                  limit,
                  maxFetches,
              }));
        pages.push({
            ms: performance.now() - start,
            queries: queries() - sent,
            ids: visible.map(row => row.id),
        });
        if (nextCursor === null) {
            break;
        }
        after = nextCursor;
    }
    return pages;
};

/**
 * Pages each persona's documents with each lister, `iterations` times after one walk to warm up, taking turns so a
 * slow moment of the machine falls on every lister alike.
 *
 * @param options - what to measure
 * @param options.listers - the listers to compare
 * @param options.personas - the subjects, by name
 * @param options.now - the gate's `now`
 * @param options.queries - the pool's query count
 * @param options.iterations - measured walks of each persona with each lister
 * @param options.limit - rows per page
 * @param options.maxFetches - fetches per page at most
 * @param options.maxPages - pages per walk at most
 * @returns a measurement per persona and lister
 */
export const measure = async ({
    listers: compared,
    personas,
    iterations,
    ...options
}: {
    readonly listers: readonly Lister[];
    readonly personas: Readonly<Record<string, number>>;
    readonly now: number;
    readonly queries: () => number;
    readonly iterations: number;
    readonly limit: number;
    readonly maxFetches: number;
    readonly maxPages: number;
}): Promise<Measurement[]> => {
    const measurements: Measurement[] = [];
    for (const [persona, subject] of Object.entries(personas)) {
        const walks = new Map(
            compared.map(lister => [lister, [] as Awaited<ReturnType<typeof walk>>[]])
        );
        for (let iteration = 0; iteration <= iterations; iteration++) {
            for (const lister of compared) {
                const pages = await walk({ ...options, lister, subject });
                if (iteration > 0) {
                    walks.get(lister)!.push(pages);
                }
            }
        }
        for (const [lister, done] of walks) {
            const [first] = done;
            const pages = done.flat();
            const times = pages.map(page => page.ms).toSorted((a, b) => a - b);
            const queries = pages.reduce((sum, page) => sum + page.queries, 0);
            measurements.push({
                persona,
                lister: lister.name,
                pages: first!.length,
                rows: first!.reduce((sum, page) => sum + page.ids.length, 0),
                queriesPerPage: queries / pages.length,
                p50: percentile(times, 50),
                p95: percentile(times, 95),
                ids: first!.flatMap(page => page.ids),
            });
        }
    }
    return measurements;
};

/**
 * Writes measurements as a Markdown table.
 *
 * @param measurements - as `measure` returns them
 * @returns a row per persona and lister
 */
export const markdownTable = (measurements: readonly Measurement[]): string =>
    [
        '| Persona | Fetcher | Pages | Rows | Queries per page | p50 ms | p95 ms |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...measurements.map(
            ({ persona, lister, pages, rows, queriesPerPage, p50, p95 }) =>
                `| ${persona} | ${lister} | ${pages} | ${rows} | ${queriesPerPage.toFixed(1)} | ${p50.toFixed(1)} | ${p95.toFixed(1)} |`
        ),
    ].join('\n');
