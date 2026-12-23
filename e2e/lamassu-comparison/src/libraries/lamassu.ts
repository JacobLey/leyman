import type { DocumentRow, DocumentsPolicy } from '@leyman/demo-lamassu-documents';
import type { CandidateFetcher, Gate, Sources } from 'lamassu';
import type { CaseContext, JoinedRow, Library, Outcome, Run } from '#internal/cases.js';
import { Pool } from 'pg';
import {
    createCursorSeal,
    createPgDocuments,
    documentsPolicy,
    documentsTranslator,
    newestFirst,
    writePgDocuments,
} from '@leyman/demo-lamassu-documents';
import { buildPolicy, createGate, defineSchema, unchecked } from 'lamassu';
import {
    adaNewestFirst,
    audit,
    compareListing,
    costPageSize,
    decideReader,
    decideRows,
    either,
    joinOutcome,
    listingPageSize,
    median,
    medianMicroseconds,
    rawJoinSql,
    refusalOf,
    runOn,
    searchesOf,
    searchLimit,
} from '#internal/cases.js';
import { writePolicy } from '#internal/policy.js';
import { adaVisible, documents, folders, now, users } from '#internal/seed.js';

/**
 * A document row's columns under the policy's names, from the table aliased `t`, with bigints read as numbers.
 */
const columns = `t.id, t.workspace_id AS "workspaceId", t.org_id AS "orgId", t.recipient_org_id AS "recipientOrgId",
    t.folder_id AS "folderId", t.created_by AS "createdBy", t.created_at::float8 AS "createdAt",
    t.archived_at::float8 AS "archivedAt", t.title`;

/**
 * Seals the walks' cursors as an app would, with a fixed secret: the cursors never leave the process.
 */
const secretBytes = 32;
const cursor = createCursorSeal(Uint8Array.from({ length: secretBytes }, () => 1));

/**
 * A gate on the demo's policy for one request, as the app makes one.
 *
 * @param sources - the data module's sources, or some changed for a case
 * @param subject - who reads
 * @returns a gate that decides as `subject`, at {@link now}
 */
const gateFor = (sources: Sources<DocumentsPolicy>, subject: number): Gate<DocumentsPolicy> =>
    createGate(documentsPolicy, {
        now,
        sources,
        audit,
        principal: { kind: 'user', id: subject },
    });

/**
 * An error as a cell names it.
 *
 * @param error - what the gate or a loader threw, which here is always an `Error`
 * @returns its class and message
 */
const classAndMessage = (error: unknown): string => {
    const { name, message } = error as Error;
    return `${name}: ${message}`;
};

/**
 * A raw join hands the gate a visible document's key with a hidden document's title. `fromKeys`, the call for rows a
 * query returned without the gate's say over what it selected, reads only the keys and loads each row itself. `filter`,
 * the call for rows the app's own query read whole, decides on the row it is handed.
 *
 * @param context - where it runs
 * @returns what the caller got
 */
const rawJoin = async ({ small }: CaseContext): Promise<Outcome> => {
    const { pool } = small.database;
    const { rows } = await pool.query<JoinedRow>(rawJoinSql);
    const gate = gateFor(createPgDocuments(pool).sources, users.ada);
    const { visible } = await gate.fromKeys('document', unchecked(rows), {
        views: ['envelope'],
        mode: 'filter',
    });
    const filtered = await gate.filter('document', rows, { views: ['envelope'] });
    const outcome = joinOutcome(
        visible.map(row => row.title),
        rows[0]!.title
    );
    const filterReturned = filtered.visible.map(row => row.title);
    return {
        text: `${outcome.text}: \`fromKeys\` reads only the key. \`filter\`, which is for rows read whole and trusts the one it is handed, ${either(filterReturned.includes(rows[0]!.title), 'returns the hidden title', 'doesn’t return the hidden title')}`,
        result: { returned: visible.map(row => row.title), filterReturned },
    };
};

/**
 * Ada reads a document she is a member of the workspace of, which is under a legal hold, while the hold can't be
 * loaded: its loader throws, leaves the key unanswered, or isn't given at all.
 *
 * @param context - where it runs
 * @returns how each read was refused, or `null` where it resolved
 */
const denyFact = async ({ small }: CaseContext): Promise<Outcome> => {
    const { sources } = createPgDocuments(small.database.pool);
    const withHold = (
        legalHold: Sources<DocumentsPolicy>['resources']['document']['facts']['legalHold'] | null
    ): Sources<DocumentsPolicy> => {
        const facts = Object.fromEntries(
            Object.entries(sources.resources.document.facts).filter(
                ([name]) => name !== 'legalHold'
            )
        );
        return {
            ...sources,
            resources: {
                ...sources.resources,
                document: {
                    ...sources.resources.document,
                    facts: (legalHold === null
                        ? facts
                        : { ...facts, legalHold }) as typeof sources.resources.document.facts,
                },
            },
        };
    };
    const read = (legalHold: Parameters<typeof withHold>[0]) => async () =>
        gateFor(withHold(legalHold), users.ada).read(
            'document',
            { id: documents.held },
            { views: ['envelope'] }
        );
    const result = {
        loaderThrows: await refusalOf(
            read(async () => {
                throw new Error('legal_holds timed out');
            }),
            classAndMessage
        ),
        keyUnanswered: await refusalOf(
            read(async () => []),
            classAndMessage
        ),
        noSource: await refusalOf(read(null), classAndMessage),
    };
    const isRefused = Object.values(result).every(value => value !== null);
    return {
        text: either(
            isRefused,
            'Rejects in all three: the loader’s error, `LamassuLoaderError` for a key it left unanswered, and `LamassuUsageError` at `createGate` when a deny rule’s fact has no source',
            'Returns the document in at least one'
        ),
        result,
    };
};

/**
 * Candidate fetches a listing page may make before it returns what it has.
 */
const listingMaxFetches = 5;

/**
 * Ada pages through the 1,500 documents she sees, newest first, 100 at a time, a new gate per page as a request per
 * page makes one.
 *
 * @param context - where it runs
 * @returns the pages and rows, and whether they came in order, each once
 */
const beyondOneAnswer = async ({ small }: CaseContext): Promise<Outcome> => {
    const data = createPgDocuments(small.database.pool);
    const pageSizes: number[] = [];
    const seen: { readonly id: number }[] = [];
    let after: string | null = null;
    do {
        const page: {
            readonly visible: readonly { readonly id: number }[];
            readonly nextCursor: string | null;
        } = await gateFor(data.sources, users.ada).page('document', {
            cursor,
            after,
            views: ['envelope'],
            order: newestFirst,
            fetch: data.fetchNewest,
            limit: listingPageSize,
            maxFetches: listingMaxFetches,
        });
        pageSizes.push(page.visible.length);
        seen.push(...page.visible);
        after = page.nextCursor;
    } while (after !== null);
    const listing = compareListing(
        seen.map(row => row.id),
        await adaNewestFirst(small.database.pool)
    );
    const outOfOrder = either(listing.isComplete, ', out of order', '');
    return {
        text: either(
            listing.isInOrder,
            `Reaches all ${adaVisible.toLocaleString('en-US')}, newest first, in ${pageSizes.length} pages of at most ${listingPageSize}, each with a cursor to the next`,
            `Reaches ${listing.reached.toLocaleString('en-US')} of ${adaVisible.toLocaleString('en-US')}${outOfOrder}`
        ),
        result: { ...listing, pageSizes },
    };
};

/**
 * Candidates for a search, newest first: the scope's `WHERE` and the full-text match in one query, as the app writes
 * it around the demo's translator.
 *
 * @param query - runs the SQL, and times it
 * @param word - what to search for
 * @returns a fetcher of the search's candidates, a page at a time
 */
export const searchFetcher =
    (
        query: (text: string, values: readonly unknown[]) => Promise<readonly DocumentRow[]>,
        word: string
    ): CandidateFetcher<DocumentsPolicy, 'document', DocumentRow, typeof newestFirst> =>
    async ({ scope, after, limit }) => {
        const values: unknown[] = [word];
        let position = '';
        if (after !== null) {
            values.push(after.createdAt, after.id);
            position = 'AND (t.created_at < $2 OR (t.created_at = $2 AND t.id > $3))';
        }
        const where = documentsTranslator.where(scope, { firstParameter: values.length + 1 });
        return unchecked(
            await query(
                `SELECT ${columns} FROM documents t
                WHERE t.tsv @@ to_tsquery('simple', $1) ${position} AND (${where.text})
                ORDER BY t.created_at DESC, t.id LIMIT ${limit}`,
                [...values, ...where.values]
            )
        );
    };

/**
 * Each persona searches for each word, newest 20 matches first, through `gate.page` with the scope's `WHERE` in the
 * search query. Each page is checked against the gate filtering every match of the word.
 *
 * @param context - where it runs
 * @returns the median time of a page and of its queries for candidates, and how many pages differed from the gate's
 * own filter
 */
const search = async ({ scaled }: CaseContext): Promise<Outcome> => {
    const { pool } = scaled.database;
    const data = createPgDocuments(pool);
    const pageTimes: number[] = [];
    const queryTimes: number[] = [];
    const pages: { readonly persona: number; readonly word: string; readonly ids: number[] }[] = [];
    let mismatches = 0;
    for (const { persona, word } of searchesOf(scaled)) {
        let queryMs = 0;
        const fetch = searchFetcher(async (text, values) => {
            const start = performance.now();
            const { rows } = await pool.query<DocumentRow>(text, [...values]);
            queryMs += performance.now() - start;
            return rows;
        }, word);
        const start = performance.now();
        const { visible } = await gateFor(data.sources, persona).page('document', {
            fetch,
            cursor,
            views: ['envelope'],
            order: newestFirst,
            limit: searchLimit,
            maxFetches: 10,
        });
        pageTimes.push(performance.now() - start);
        queryTimes.push(queryMs);
        const ids = visible.map(row => row.id);
        pages.push({ persona, word, ids });

        const { rows: matches } = await pool.query<DocumentRow>(
            `SELECT ${columns} FROM documents t WHERE t.tsv @@ to_tsquery('simple', $1) ORDER BY t.created_at DESC, t.id`,
            [word]
        );
        const filtered = await gateFor(data.sources, persona).filter(
            'document',
            unchecked(matches),
            { views: ['envelope'] }
        );
        const expected = filtered.visible.slice(0, searchLimit).map(row => row.id);
        mismatches += Number(JSON.stringify(expected) !== JSON.stringify(ids));
    }
    const pageMs = median(pageTimes);
    const queryMs = median(queryTimes);
    const matching = either(
        mismatches === 0,
        'every page matches',
        `${mismatches} pages differ from`
    );
    return {
        text: `${pageMs.toFixed(1)} ms median for the page, of which ${queryMs.toFixed(1)} ms is the search query with the scope's WHERE; ${matching} the gate filtering every match`,
        result: {
            searches: pages.length,
            medianPageMs: Number(pageMs.toFixed(2)),
            medianQueryMs: Number(queryMs.toFixed(2)),
            mismatches,
            pages,
        },
    };
};

/**
 * Dee sees a document through a share of its folder, and files it in the folder above, which isn't shared with her.
 *
 * @param context - where it runs
 * @returns what the gate decided, and the document's folder after
 */
const writeHides = async ({ small }: CaseContext): Promise<Outcome> => {
    const { pool } = small.database;
    const decided = await writePgDocuments(pool, async write => {
        const gate = createGate(writePolicy, {
            now,
            audit,
            principal: { kind: 'user', id: users.dee },
            sources: write.sources,
        });
        // Never applied: the case is what the gate decides before anything is written
        return gate.authorize('document', {
            op: 'file',
            key: { id: documents.filed },
            patch: { folderId: folders.unshared },
            views: [],
        });
    });
    const { rows } = await pool.query<{ folderId: number }>(
        'SELECT folder_id AS "folderId" FROM documents WHERE id = $1',
        [documents.filed]
    );
    const folderAfter = rows[0]!.folderId;
    const checks = (
        decided as { readonly verdicts?: readonly { readonly check: string }[] }
    ).verdicts?.map(({ check }) => check);
    return {
        text: either(
            decided.outcome === 'forbidden',
            `Refuses before writing: forbidden by \`${String(checks?.join('`, `'))}\`, the op's \`keepsVisible\``,
            `Approves it (${decided.outcome})`
        ),
        result: { outcome: decided.outcome, checks, folderAfter },
    };
};

/**
 * Wraps a pool's `query` to count what it sends.
 *
 * @param pool - the pool, wrapped in place
 * @returns how many queries it has sent so far
 */
const countQueries = (pool: Pool): (() => number) => {
    let sent = 0;
    const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
    pool.query = ((...args: unknown[]) => {
        sent++;
        return query(...args);
    }) as Pool['query'];
    return () => sent;
};

/**
 * Candidate fetches a page of the queries-per-page case may make.
 */
const costMaxFetches = 20;

/**
 * Each persona pages through its documents newest first, 50 at a time, for up to 10 pages, with the demo's pg data
 * module. Counts the queries each page sends: viewer facts, candidates, and the row facts of the candidates.
 *
 * @param context - where it runs
 * @returns queries per page, per persona
 */
const queriesPerPage = async ({ scaled }: CaseContext): Promise<Outcome> => {
    const pool = new Pool({ connectionString: scaled.database.url, max: 2 });
    try {
        const sent = countQueries(pool);
        const data = createPgDocuments(pool);
        const personas: {
            readonly persona: number;
            readonly pages: number;
            readonly queriesPerPage: number;
        }[] = [];
        for (const persona of scaled.personas) {
            const before = sent();
            let pages = 0;
            let after: string | null = null;
            do {
                const page: { readonly nextCursor: string | null } = await gateFor(
                    data.sources,
                    persona
                ).page('document', {
                    cursor,
                    after,
                    views: ['envelope'],
                    order: newestFirst,
                    fetch: data.fetchNewest,
                    limit: costPageSize,
                    maxFetches: costMaxFetches,
                });
                pages++;
                after = page.nextCursor;
            } while (after !== null && pages < 10);
            personas.push({
                persona,
                pages,
                queriesPerPage: Number(((sent() - before) / pages).toFixed(1)),
            });
        }
        const counts = personas.map(({ queriesPerPage: count }) => count);
        const low = Math.min(...counts);
        const high = Math.max(...counts);
        const range = either(low === high, String(low), `${low} to ${high}`);
        return {
            text: `${range} queries per page of ${costPageSize}: viewer facts, candidates, then each row fact`,
            result: { personas },
        };
    } finally {
        await pool.end();
    }
};

/**
 * The time-to-decide case's policy, in lamassu.
 */
const decideSchema = defineSchema({
    subject: 'integer',
    facts: { memberWorkspaces: 'set<integer>', suspended: 'boolean' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'integer', workspaceId: 'integer', createdBy: 'integer' },
            immutable: [],
            facts: { legalHold: { key: 'id', type: 'boolean' } },
            views: { envelope: ['id'] },
        },
    },
});
const decidePolicy = buildPolicy(decideSchema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                ],
                deny: [
                    $.rule('suspended', $.is($.fact('suspended'))),
                    $.rule('legalHold', $.is($.fact('legalHold'))),
                ],
            },
        },
    }),
});

/**
 * A request deciding the 50 rows, every fact in memory: a new gate, then `filter`.
 *
 * @returns how many it saw
 */
export const decideWithLamassu = async (): Promise<number> => {
    const holds = new Map(decideRows.map(row => [row.id, row.legalHold]));
    const gate = createGate(decidePolicy, {
        now,
        audit,
        principal: { kind: 'user', id: decideReader.id },
        sources: {
            facts: {
                memberWorkspaces: () => decideReader.workspaces,
                suspended: () => decideReader.suspended,
            },
            resources: {
                document: {
                    facts: {
                        legalHold: keys => keys.map(key => ({ key, value: holds.get(key.id)! })),
                    },
                },
            },
        },
    });
    const { visible } = await gate.filter(
        'document',
        decideRows.map(({ id, workspaceId, createdBy }) => ({ id, workspaceId, createdBy })),
        { views: ['envelope'] }
    );
    return visible.length;
};

/**
 * Requests timed for the median of the time-to-decide case.
 */
const timedRequests = 2000;

/**
 * Times {@link decideWithLamassu}.
 *
 * @returns the median time of a request
 */
const decide = async (): Promise<Outcome> => {
    const visible = await decideWithLamassu();
    const microseconds = await medianMicroseconds(decideWithLamassu, timedRequests);
    return {
        text: `${Math.round(microseconds)} µs: a new gate, then \`filter\``,
        result: { visible, microseconds: Number(microseconds.toFixed(1)) },
    };
};

/**
 * The library the comparison is about, on the demo's policy and its data module on the pg driver.
 */
export const lamassuLibrary: Library = {
    name: 'lamassu',
    packageName: 'lamassu',
    with: ['pg'],
    setup: "The demo's documents policy, with its data module on the pg driver (`demos/lamassu-documents`), and a gate per request.",
    service: null,
    start: async (context: CaseContext): Promise<Run> => ({
        cases: {
            'raw-join': runOn(context, rawJoin),
            'deny-fact': runOn(context, denyFact),
            'beyond-one-answer': runOn(context, beyondOneAnswer),
            search: runOn(context, search),
            'write-hides': runOn(context, writeHides),
            'queries-per-page': runOn(context, queriesPerPage),
            'decide-50': decide,
        },
        close: async () => {},
    }),
};
