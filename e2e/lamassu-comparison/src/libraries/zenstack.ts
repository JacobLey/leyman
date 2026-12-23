import type { ClientContract } from '@zenstackhq/orm';
import type { CaseContext, Library, Outcome, Run } from '#internal/cases.js';
import type { Database } from '#internal/database.js';
import { ZenStackClient } from '@zenstackhq/orm';
import { PostgresDialect } from '@zenstackhq/orm/dialects/postgres';
import { PolicyPlugin } from '@zenstackhq/plugin-policy';
import { Pool } from 'pg';
import {
    adaNewestFirst,
    compareListing,
    costPageSize,
    either,
    joinOutcome,
    listingPageSize,
    messageOf,
    rawJoinSql,
    runOn,
} from '#internal/cases.js';
import { appRole } from '#internal/database.js';
import { adaVisible, documents, folders, users } from '#internal/seed.js';
import { schema } from '#internal/zenstack/schema.js';

/**
 * A ZenStack client with the policy plugin, as the user.
 *
 * @param pool - its connections
 * @param user - `auth()`
 * @param onQuery - called for each query it runs
 * @returns a client whose queries hold the model's `@@allow` and `@@deny` rules for `user`
 */
const policyClient = (
    pool: Pool,
    user: number,
    onQuery: () => void
): ClientContract<typeof schema> => {
    const client = new ZenStackClient(schema, {
        dialect: new PostgresDialect({ pool }),
        log: event => {
            if (event.level === 'query') {
                onQuery();
            }
        },
    });
    return client.$use(new PolicyPlugin()).$setAuth({ id: user });
};

/**
 * A ZenStack client with the policy plugin, as the user, on a pool of {@link appRole}, closed once `run` is done.
 *
 * @param database - where
 * @param user - `auth()`
 * @param run - what to do with it
 * @param onQuery - called for each query it runs
 * @returns what `run` returned
 */
const withClient = async <T>(
    database: Database,
    user: number,
    run: (db: ReturnType<typeof policyClient>) => Promise<T>,
    onQuery: () => void = () => {}
): Promise<T> => {
    const pool = new Pool({ connectionString: database.appUrl, max: 2 });
    try {
        return await run(policyClient(pool, user, onQuery));
    } finally {
        await pool.end();
    }
};

/**
 * Runs a call that may be refused.
 *
 * @param call - what the policy may refuse
 * @returns what it returned, or its error
 */
const attempt = async <T>(
    call: () => Promise<T>
): Promise<{ readonly error: string } | { readonly value: T }> => {
    try {
        return { value: await call() };
    } catch (error) {
        return { error: messageOf(error).split('\n', 1)[0]! };
    }
};

/**
 * The raw join through the policy client, and the same join written with its query builder, which also joins a title ada
 * sees, and gets it.
 *
 * @param context - where it runs
 * @returns what each returned
 */
const rawJoin = async ({ small }: CaseContext): Promise<Outcome> => {
    const { database } = small;
    const { rows } = await database.pool.query<{ title: string }>(rawJoinSql);
    const hidden = rows[0]!.title;
    const result = await withClient(database, users.ada, async db => {
        const raw = await attempt(async () => db.$queryRawUnsafe<{ title: string }[]>(rawJoinSql));
        const titlesFrom = async (titled: number): Promise<readonly string[]> => {
            const built = await db.$qb
                .selectFrom('Document as a')
                .innerJoin('Document as b', join => join.on('b.id', '=', titled))
                .select(['a.id', 'b.title'])
                .where('a.id', '=', documents.visible)
                .execute();
            return built.map(row => row.title);
        };
        return {
            queryRaw: raw,
            queryBuilder: await titlesFrom(documents.hidden),
            queryBuilderVisible: await titlesFrom(documents.alsoVisible),
        };
    });
    const refusal = (result.queryRaw as { readonly error?: string }).error;
    const built = joinOutcome(result.queryBuilder, hidden);
    return {
        text: either(
            refusal !== undefined,
            `Refuses raw SQL through its policy client (“${String(refusal)}”). The same join in its query builder: ${built.text.toLowerCase()}, as the policy holds for both tables (joined to a title ada sees, it returns ${result.queryBuilderVisible.length})`,
            `Runs raw SQL through its policy client: ${JSON.stringify(result.queryRaw)}`
        ),
        result,
    };
};

/**
 * The held document, read while the legal holds can't be read: the role's `SELECT` on them is revoked.
 *
 * @param context - where it runs
 * @returns the error
 */
const denyFact = async ({ small }: CaseContext): Promise<Outcome> => {
    const { database } = small;
    await database.admin(`REVOKE SELECT ON legal_holds FROM ${appRole}`);
    try {
        const read = await withClient(database, users.ada, async db =>
            attempt(
                async () =>
                    db.document.findUnique({
                        where: { id: documents.held },
                        select: { id: true },
                    }) as Promise<{ readonly id: number } | null>
            )
        );
        return {
            text: either(
                'error' in read,
                'Fails closed: the hold is part of the query, which errors when it can’t be read. There is no separate load to go missing',
                `Returns ${JSON.stringify(read)}`
            ),
            result: read,
        };
    } finally {
        await database.admin(`GRANT SELECT ON legal_holds TO ${appRole}`);
    }
};

/**
 * Ada pages through her documents newest first, 100 at a time, with `findMany`'s cursor.
 *
 * @param context - where it runs
 * @returns the rows, and whether they came in order, each once
 */
const beyondOneAnswer = async ({ small }: CaseContext): Promise<Outcome> => {
    const seen = await withClient(small.database, users.ada, async db => {
        const rows: { readonly id: number }[] = [];
        for (;;) {
            const last = rows.at(-1);
            const page = (await db.document.findMany({
                select: { id: true },
                orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
                take: listingPageSize,
                ...(last !== undefined && { cursor: { id: last.id }, skip: 1 }),
            })) as { readonly id: number }[];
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
            `Reaches all ${adaVisible.toLocaleString('en-US')}, newest first, with \`findMany\`’s cursor: the policy is in each page’s query`,
            `Reaches ${listing.reached.toLocaleString('en-US')} of ${adaVisible.toLocaleString('en-US')}`
        ),
        result: listing,
    };
};

/**
 * How a write reads in the write case's cell.
 *
 * @param call - the method that wrote
 * @param outcome - its error, if it threw, and the document's folder after
 * @returns whether it threw, and whether the document moved
 */
const describeWrite = (
    call: string,
    outcome: { readonly error?: string; readonly folderAfter: number }
): string => {
    const threw = either(
        outcome.error === undefined,
        'succeeds',
        `throws (“${String(outcome.error)}”)`
    );
    return `\`${call}\` ${threw}, and the document ${either(outcome.folderAfter === folders.unshared, 'moved', 'stayed')}`;
};

/**
 * Dee files the document in the folder above with `update()`, then, from where it was, with `updateMany()`. The model's
 * `post-update` rule checks the row each leaves.
 *
 * @param context - where it runs
 * @returns what each did, and the document's folder after each
 */
const writeHides = async ({ small }: CaseContext): Promise<Outcome> => {
    const { database } = small;
    const folderOf = async (): Promise<number> => {
        const { rows } = await database.pool.query<{ folderId: number }>(
            'SELECT folder_id AS "folderId" FROM documents WHERE id = $1',
            [documents.filed]
        );
        return rows[0]!.folderId;
    };
    const restore = async (): Promise<void> => {
        await database.pool.query('UPDATE documents SET folder_id = $1 WHERE id = $2', [
            folders.shared,
            documents.filed,
        ]);
    };
    const result = await withClient(database, users.dee, async db => {
        const update = await attempt(
            async () =>
                db.document.update({
                    where: { id: documents.filed },
                    data: { folderId: folders.unshared },
                    select: { id: true },
                }) as Promise<{ readonly id: number }>
        );
        const afterUpdate = await folderOf();
        await restore();
        const updateMany = await attempt(async () =>
            db.document.updateMany({
                where: { id: documents.filed },
                data: { folderId: folders.unshared },
            })
        );
        const afterUpdateMany = await folderOf();
        await restore();
        return {
            update: { ...update, folderAfter: afterUpdate },
            updateMany: { ...updateMany, folderAfter: afterUpdateMany },
        };
    });
    return {
        text: `With a \`post-update\` rule on the model, which checks the row as written: ${describeWrite('update()', result.update)}; ${describeWrite('updateMany()', result.updateMany)}`,
        result,
    };
};

/**
 * One page of each persona's documents, newest first, with `findMany`. Counts the queries ZenStack logs.
 *
 * @param context - where it runs
 * @returns the most queries a persona's page sent
 */
const queriesPerPage = async ({ scaled }: CaseContext): Promise<Outcome> => {
    const counts: number[] = [];
    for (const persona of scaled.personas) {
        let sent = 0;
        await withClient(
            scaled.database,
            persona,
            async db =>
                db.document.findMany({
                    select: { id: true, title: true },
                    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
                    take: costPageSize,
                }),
            () => {
                sent++;
            }
        );
        counts.push(sent);
    }
    const most = Math.max(...counts);
    return {
        text: `${most}: the policy is part of \`findMany\`’s query`,
        result: { queriesPerPage: most },
    };
};

/**
 * ZenStack v3's ORM with its policy plugin, on a model of the demo's tables (`src/zenstack/schema.zmodel`).
 */
export const zenstackLibrary: Library = {
    name: 'ZenStack',
    packageName: '@zenstackhq/orm',
    with: ['@zenstackhq/plugin-policy', 'kysely', 'pg'],
    setup: `The policy plugin, with \`$setAuth\` per request, on a model of the demo's tables whose \`@@allow\` and \`@@deny\` rules hold the demo policy's rules that the cases reach, connected as a role that doesn't own the tables (${appRole}).`,
    service: null,
    start: async (context: CaseContext): Promise<Run> => ({
        cases: {
            'raw-join': runOn(context, rawJoin),
            'deny-fact': runOn(context, denyFact),
            'beyond-one-answer': runOn(context, beyondOneAnswer),
            search: 'Not measured: its policy is a WHERE clause in the query, as lamassu’s scope is',
            'write-hides': runOn(context, writeHides),
            'queries-per-page': runOn(context, queriesPerPage),
            'decide-50': 'Decided in the database, as part of each query',
        },
        close: async () => {},
    }),
};
