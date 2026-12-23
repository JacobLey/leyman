import type { CaseContext, Library, Outcome, Run } from '#internal/cases.js';
import type { Database } from '#internal/database.js';
import { Client } from 'pg';
import {
    createPgDocuments,
    documentsPolicy,
    documentsTranslator,
} from '@leyman/demo-lamassu-documents';
import { createGate } from 'lamassu';
import {
    adaNewestFirst,
    audit,
    compareListing,
    costPageSize,
    either,
    joinOutcome,
    listingPageSize,
    median,
    rawJoinSql,
    refusalOf,
    runOn,
    searchLimit,
    visibleJoinSql,
} from '#internal/cases.js';
import { appRole } from '#internal/database.js';
import { adaVisible, documents, folders, now, users } from '#internal/seed.js';

/**
 * A value as an SQL literal, for a policy, which takes no parameters.
 *
 * @param value - a parameter of the translator's SQL: null, a number, a string, or an array of them
 * @returns the value written as SQL
 */
const literal = (value: unknown): string => {
    if (Array.isArray(value)) {
        return `'{${value.join(',')}}'`;
    }
    return typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`;
};

/**
 * The persona's scope of the demo's policy, as lamassu's translator writes it, with the persona's facts as literals:
 * RLS's best case, since the planner sees the values. A policy written by hand reads them with subqueries on a session
 * setting instead.
 *
 * @param database - where the persona's facts are
 * @param persona - the user
 * @returns the predicate over `documents`, and whether the scope is exact (holds for exactly the rows the gate allows)
 */
const policyFor = async (
    database: Database,
    persona: number
): Promise<{ readonly predicate: string; readonly isExact: boolean }> => {
    const gate = createGate(documentsPolicy, {
        now,
        audit,
        principal: { kind: 'user', id: persona },
        sources: createPgDocuments(database.pool).sources,
    });
    const scope = await gate.scope('document', { views: ['envelope'] });
    const { text, values } = documentsTranslator.where(scope, { alias: 'documents' });
    return {
        predicate: text.replaceAll(/\$(?<index>\d+)/gv, (_match, index: string) =>
            literal(values[Number(index) - 1])
        ),
        isExact: scope.exact,
    };
};

/**
 * Turns row-level security on for documents, with the persona's policy for each command given, runs `run` connected
 * as {@link appRole}, then drops the policies and turns it off.
 *
 * @param database - where
 * @param persona - whose policy
 * @param commands - which commands the policy covers
 * @param run - what to do as the app
 * @returns what `run` returned
 */
const asApp = async <T>(
    database: Database,
    persona: number,
    commands: readonly ('SELECT' | 'UPDATE')[],
    run: (app: Client) => Promise<T>
): Promise<T> => {
    const { predicate } = await policyFor(database, persona);
    await database.admin(
        [
            'ALTER TABLE documents ENABLE ROW LEVEL SECURITY',
            ...commands.map(
                command =>
                    `CREATE POLICY persona_${command.toLowerCase()} ON documents FOR ${command} TO ${appRole} USING (${predicate})`
            ),
        ].join(';\n')
    );
    const app = new Client({ connectionString: database.appUrl });
    try {
        await app.connect();
        return await run(app);
    } finally {
        await app.end();
        await database.admin(
            [
                ...commands.map(
                    command => `DROP POLICY persona_${command.toLowerCase()} ON documents`
                ),
                'ALTER TABLE documents DISABLE ROW LEVEL SECURITY',
            ].join(';\n')
        );
    }
};

const hiddenTitle = async (database: Database): Promise<string> => {
    const { rows } = await database.pool.query<{ title: string }>(
        'SELECT title FROM documents WHERE id = $1',
        [documents.hidden]
    );
    return rows[0]!.title;
};

/**
 * The raw join, run by the app with ada's policy, and by the table's owner for contrast. The app also joins a title ada
 * sees, which it gets.
 *
 * @param context - where it runs
 * @returns the titles each got
 */
const rawJoin = async ({ small }: CaseContext): Promise<Outcome> => {
    const { database } = small;
    const hidden = await hiddenTitle(database);
    const [returned, returnedVisible] = await asApp(database, users.ada, ['SELECT'], async app => {
        const titlesOf = async (sql: string): Promise<readonly string[]> => {
            const { rows } = await app.query<{ title: string }>(sql);
            return rows.map(row => row.title);
        };
        return [await titlesOf(rawJoinSql), await titlesOf(visibleJoinSql)] as const;
    });
    const { rows: asOwner } = await database.pool.query<{ title: string }>(rawJoinSql);
    const outcome = joinOutcome(returned, hidden);
    return {
        text: `${outcome.text}: the policy holds for both sides of the join, so one with a title ada sees returns ${returnedVisible.length} (the table's owner, which skips the policy, gets the hidden title)`,
        result: { returned, returnedVisible, asOwner: asOwner.map(row => row.title) },
    };
};

/**
 * The app reads the held document while the legal holds can't be read: its role's `SELECT` on them is revoked.
 *
 * @param context - where it runs
 * @returns the error
 */
const denyFact = async ({ small }: CaseContext): Promise<Outcome> => {
    const { database } = small;
    await database.admin(`REVOKE SELECT ON legal_holds FROM ${appRole}`);
    try {
        const error = await asApp(database, users.ada, ['SELECT'], async app =>
            refusalOf(async () =>
                app.query('SELECT id FROM documents WHERE id = $1', [documents.held])
            )
        );
        return {
            text: either(
                error === null,
                'Returns the document',
                'Fails closed: the hold is a subquery of the policy, so the whole statement errors when it can’t be read. There is no separate load to go missing'
            ),
            result: { error },
        };
    } finally {
        await database.admin(`GRANT SELECT ON legal_holds TO ${appRole}`);
    }
};

/**
 * The app pages through ada's documents newest first, 100 at a time, by keyset.
 *
 * @param context - where it runs
 * @returns the rows, and whether they came in order, each once
 */
const beyondOneAnswer = async ({ small }: CaseContext): Promise<Outcome> => {
    const seen = await asApp(small.database, users.ada, ['SELECT'], async app => {
        const rows: { readonly id: number; readonly createdAt: number }[] = [];
        for (;;) {
            const last = rows.at(-1);
            const { rows: page } = await app.query<{ id: number; createdAt: number }>(
                `SELECT id, created_at::float8 AS "createdAt" FROM documents
                ${last === undefined ? '' : 'WHERE created_at < $1 OR (created_at = $1 AND id > $2)'}
                ORDER BY created_at DESC, id LIMIT ${listingPageSize}`,
                last === undefined ? [] : [last.createdAt, last.id]
            );
            rows.push(...page);
            if (page.length < listingPageSize) {
                return rows;
            }
        }
    });
    const listing = compareListing(
        seen.map(row => row.id),
        await adaNewestFirst(small.database.pool)
    );
    return {
        text: either(
            listing.isInOrder,
            `Reaches all ${adaVisible.toLocaleString('en-US')}, newest first: the app pages its own query, and the policy holds in each`,
            `Reaches ${listing.reached.toLocaleString('en-US')} of ${adaVisible.toLocaleString('en-US')}`
        ),
        result: listing,
    };
};

/**
 * A search for `$1`, newest matches first.
 *
 * @param where - more conditions, after the match
 * @returns the SQL
 */
const searchQuery = (where: string): string =>
    `SELECT id FROM documents WHERE tsv @@ to_tsquery('simple', $1)${where} ORDER BY created_at DESC, id LIMIT ${searchLimit}`;

/**
 * Each persona searches for each word, newest 20 matches first, with the policy in RLS, and the same predicate in
 * the query, run by the owner, which RLS doesn't apply to. They take turns to go first, since the first of two finds
 * fewer of the pages it reads in memory.
 *
 * @param context - where it runs
 * @returns the median time of each, and how many searches returned different rows
 */
const search = async ({ scaled }: CaseContext): Promise<Outcome> => {
    const { database } = scaled;
    const underRls: number[] = [];
    const inQuery: number[] = [];
    let mismatches = 0;
    const timed = async (
        client: Client,
        text: string,
        word: string
    ): Promise<{ readonly ms: number; readonly ids: string }> => {
        const start = performance.now();
        const { rows } = await client.query<{ id: number }>(text, [word]);
        return { ms: performance.now() - start, ids: rows.map(row => row.id).join(',') };
    };
    const owner = new Client({ connectionString: database.url });
    await owner.connect();
    try {
        for (const persona of scaled.personas) {
            const { predicate } = await policyFor(database, persona);
            await asApp(database, persona, ['SELECT'], async app => {
                // Each persona searches for each word
                for (const word of scaled.words) {
                    const run = {
                        rls: async () => timed(app, searchQuery(''), word),
                        own: async () => timed(owner, searchQuery(` AND (${predicate})`), word),
                    };
                    const isRlsFirst = underRls.length % 2 === 0;
                    const first = await run[isRlsFirst ? 'rls' : 'own']();
                    const second = await run[isRlsFirst ? 'own' : 'rls']();
                    const [rls, own] = isRlsFirst ? [first, second] : [second, first];
                    underRls.push(rls.ms);
                    inQuery.push(own.ms);
                    mismatches += Number(rls.ids !== own.ids);
                }
            });
        }
    } finally {
        await owner.end();
    }
    const rlsMs = median(underRls);
    const queryMs = median(inQuery);
    const matching = either(
        mismatches === 0,
        'the same rows',
        `${mismatches} searches returned different rows`
    );
    return {
        text: `${rlsMs.toFixed(1)} ms median (${queryMs.toFixed(1)} ms with the same predicate in the query instead); ${matching}`,
        result: {
            searches: underRls.length,
            medianMs: Number(rlsMs.toFixed(2)),
            medianInQueryMs: Number(queryMs.toFixed(2)),
            mismatches,
        },
    };
};

/**
 * Dee's app files the document in the folder above, which isn't shared with her, with an `UPDATE` policy that has
 * `USING` and no `WITH CHECK`.
 *
 * @param context - where it runs
 * @returns the error, and the document's folder after
 */
const writeHides = async ({ small }: CaseContext): Promise<Outcome> => {
    const { database } = small;
    const error = await asApp(database, users.dee, ['SELECT', 'UPDATE'], async app =>
        refusalOf(async () =>
            app.query('UPDATE documents SET folder_id = $1 WHERE id = $2', [
                folders.unshared,
                documents.filed,
            ])
        )
    );
    const { rows } = await database.pool.query<{ folderId: number }>(
        'SELECT folder_id AS "folderId" FROM documents WHERE id = $1',
        [documents.filed]
    );
    const folderAfter = rows[0]!.folderId;
    return {
        text: either(
            folderAfter === folders.shared,
            `Refuses the write: without a \`WITH CHECK\`, the \`UPDATE\` policy’s \`USING\` checks the new row too, so the statement errors (“${String(error)}”) and nothing is written`,
            'Writes it'
        ),
        result: { error, folderAfter },
    };
};

/**
 * One page of each persona's documents, newest first: a single query, with the policy in it.
 *
 * @param context - where it runs
 * @returns queries per page, which is the one query
 */
const queriesPerPage = async ({ scaled }: CaseContext): Promise<Outcome> => {
    for (const persona of scaled.personas) {
        await asApp(scaled.database, persona, ['SELECT'], async app =>
            app.query(
                `SELECT id, title FROM documents ORDER BY created_at DESC, id LIMIT ${costPageSize}`
            )
        );
    }
    return { text: '1: the policy is part of the page’s query', result: { queriesPerPage: 1 } };
};

/**
 * Postgres's row-level security, as the role {@link appRole}, with the demo policy's predicate for the persona.
 */
export const rlsLibrary: Library = {
    name: 'Postgres RLS',
    packageName: null,
    with: ['pg'],
    setup: `A policy per persona holding lamassu's scope for it, written by the demo's translator with the persona's facts as literals (RLS's best case), for a role without \`BYPASSRLS\` that doesn't own the tables (${appRole}).`,
    service: null,
    start: async (context: CaseContext): Promise<Run> => ({
        cases: {
            'raw-join': runOn(context, rawJoin),
            'deny-fact': runOn(context, denyFact),
            'beyond-one-answer': runOn(context, beyondOneAnswer),
            search: runOn(context, search),
            'write-hides': runOn(context, writeHides),
            'queries-per-page': runOn(context, queriesPerPage),
            'decide-50': 'Decided in the database, as part of each query: see the search row',
        },
        close: async () => {},
    }),
};
