import type { Pool } from 'pg';
import type { Dataset } from '#internal/seed.js';
import { documents } from '#internal/seed.js';

/**
 * The cases, in the report's order. Cost is two rows: queries per page, and the time to decide 50 rows.
 */
export const caseIds = [
    'raw-join',
    'deny-fact',
    'beyond-one-answer',
    'search',
    'write-hides',
    'queries-per-page',
    'decide-50',
] as const;

/**
 * A case of the report.
 */
export type CaseId = (typeof caseIds)[number];

/**
 * A value the report can hold as JSON.
 */
export type Json =
    | boolean
    | number
    | string
    | readonly Json[]
    | { readonly [key: string]: Json | undefined }
    | null;

/**
 * What a library did in a case it ran: how the table reads it, and the result it read that from.
 */
export interface Outcome {
    readonly text: string;
    readonly result: Json;
}

/**
 * A service a library needs: where its HTTP API is, and the image it runs, for the report.
 */
export interface Service {
    readonly url: string;
    readonly image: string;
}

/**
 * The services the cases need. A service that isn't given is `null`, and the library that needs it isn't run.
 */
export interface Services {
    /**
     * OpenFGA's HTTP API, such as `http://openfga:8080`.
     */
    readonly openfga: Service | null;
    /**
     * Cerbos's HTTP API, with its admin API on, such as `http://cerbos:3592`.
     */
    readonly cerbos: Service | null;
}

/**
 * What a library's cases run on.
 */
export interface CaseContext {
    /**
     * The small dataset, for the cases about behaviour.
     */
    readonly small: Dataset;
    /**
     * The dataset the search and cost cases run on: the demo's bench dataset in the report, the small one in tests.
     */
    readonly scaled: Dataset;
    readonly services: Services;
}

/**
 * A library's cases, once it is set up: each one a function that runs it, or, for a case the library has nothing to
 * run for, why.
 */
export interface Run {
    readonly cases: Readonly<Record<CaseId, string | (() => Promise<Outcome>)>>;
    readonly close: () => Promise<void>;
}

/**
 * A library in the comparison.
 */
export interface Library {
    /**
     * Name shown in the report.
     */
    readonly name: string;
    /**
     * Its npm package, for its version and link, or `null` for Postgres's row-level security.
     */
    readonly packageName: string | null;
    /**
     * Other packages its setup needs.
     */
    readonly with: readonly string[];
    /**
     * How it is set up, for the report.
     */
    readonly setup: string;
    /**
     * The service it needs, whose image the report names, or `null`.
     */
    readonly service: keyof Services | null;
    readonly start: (context: CaseContext) => Promise<Run>;
}

/**
 * Document `documents.visible`'s key and columns, with the title of another. Every column under the policy's name.
 *
 * @param titled - the document whose title it takes
 * @returns a query for one {@link JoinedRow}
 */
const joinSql = (
    titled: number
): string => `SELECT a.id, a.workspace_id AS "workspaceId", a.org_id AS "orgId",
    a.recipient_org_id AS "recipientOrgId", a.folder_id AS "folderId", a.created_by AS "createdBy",
    a.created_at::float8 AS "createdAt", a.archived_at::float8 AS "archivedAt", b.title
    FROM documents a JOIN documents b ON b.id = ${titled}
    WHERE a.id = ${documents.visible}`;

/**
 * The raw join of the first case: document `documents.visible`'s key and columns, with the title of
 * `documents.hidden`, which the reader can't see.
 */
export const rawJoinSql = joinSql(documents.hidden);

/**
 * The same join with the title of `documents.alsoVisible`, which the reader sees too. A library that returns no row
 * for {@link rawJoinSql} runs this one as well, so its cell shows that the policy left the row out, not the join.
 */
export const visibleJoinSql = joinSql(documents.alsoVisible);

/**
 * The documents ada sees, newest first and then by id: what listing them all must return, in that order.
 *
 * @param pool - the small dataset's
 * @returns their ids
 */
export const adaNewestFirst = async (pool: Pool): Promise<readonly number[]> => {
    const { rows } = await pool.query<{ id: number }>(
        `SELECT id FROM documents WHERE workspace_id = 1 AND archived_at IS NULL
        AND id NOT IN (SELECT document_id FROM legal_holds) ORDER BY created_at DESC, id`
    );
    return rows.map(row => row.id);
};

/**
 * How a listing of ada's documents compares with {@link adaNewestFirst}.
 *
 * @param listed - the ids listed, in the order listed
 * @param expected - every one she sees, in order
 * @returns how many distinct ones it reached, and whether it reached exactly those, in order
 */
export const compareListing = (
    listed: readonly number[],
    expected: readonly number[]
): { readonly reached: number; readonly isComplete: boolean; readonly isInOrder: boolean } => {
    const distinct = new Set(listed);
    return {
        reached: distinct.size,
        isComplete:
            JSON.stringify(listed.toSorted((a, b) => a - b)) ===
            JSON.stringify(expected.toSorted((a, b) => a - b)),
        isInOrder: JSON.stringify(listed) === JSON.stringify(expected),
    };
};

/**
 * A row the raw join returns.
 */
export interface JoinedRow {
    readonly id: number;
    readonly workspaceId: number;
    readonly orgId: number;
    readonly recipientOrgId: number | null;
    readonly folderId: number | null;
    readonly createdBy: number;
    readonly createdAt: number;
    readonly archivedAt: number | null;
    readonly title: string;
}

/**
 * How the raw join case reads: whether the hidden document's title reached the caller.
 *
 * @param returned - the titles the caller got
 * @param hiddenTitle - the hidden document's
 * @returns the cell
 */
export const joinOutcome = (returned: readonly string[], hiddenTitle: string): Outcome => {
    let text = `Returns the row as stored ("${returned.join('", "')}")`;
    if (returned.includes(hiddenTitle)) {
        text = `Leaks: returns the hidden document's title ("${hiddenTitle}")`;
    } else if (returned.length === 0) {
        text = 'Returns no row';
    }
    return { text, result: { returned } };
};

/**
 * How many rows the time-to-decide case decides.
 */
const decideRowCount = 50;
/**
 * How many workspaces the time-to-decide case's rows are spread over, in turn.
 */
const decideWorkspaceCount = 5;
/**
 * The time-to-decide case's reader wrote every this many rows, from the first.
 */
const decideAuthoredEvery = 7;

/**
 * The 50 rows of the time-to-decide case, decided by every library with the same small policy: a document is seen by
 * its author and by members of its workspace, unless it is under a legal hold or the reader is suspended. The reader
 * is a member of 2 of the 5 workspaces and the author of every seventh document; none is held.
 */
export const decideRows = Array.from({ length: decideRowCount }, (_, index) => ({
    id: index + 1,
    workspaceId: (index % decideWorkspaceCount) + 1,
    createdBy: index % decideAuthoredEvery === 0 ? 1 : 2,
    legalHold: false,
}));

/**
 * The reader of the time-to-decide case: user 1, a member of workspaces 1 and 2, not suspended.
 */
export const decideReader = { id: 1, workspaces: [1, 2], suspended: false } as const;

/**
 * How many rows of {@link decideRows} the reader sees.
 */
export const decideVisible = decideRows.filter(
    row =>
        row.createdBy === decideReader.id ||
        (decideReader.workspaces as readonly number[]).includes(row.workspaceId)
).length;

/**
 * The middle of some samples (the lower of the two middle ones, for an even count).
 *
 * @param samples - at least one
 * @returns the middle sample, once sorted
 */
export const median = (samples: readonly number[]): number =>
    samples.toSorted((a, b) => a - b)[Math.floor((samples.length - 1) / 2)]!;

/**
 * Runs for warm-up before the measured runs: this fraction of them, rounded up.
 */
const warmUpDivisor = 5;
const microsecondsPerMillisecond = 1000;

/**
 * Times a function, after warming it up, and returns its median time.
 *
 * @param run - what to time
 * @param iterations - how many measured runs
 * @returns the middle of the measured times, in microseconds
 */
export const medianMicroseconds = async (
    run: () => Promise<unknown>,
    iterations: number
): Promise<number> => {
    for (let warm = 0; warm < Math.ceil(iterations / warmUpDivisor); warm++) {
        await run();
    }
    const times: number[] = [];
    for (let iteration = 0; iteration < iterations; iteration++) {
        const start = performance.now();
        await run();
        times.push((performance.now() - start) * microsecondsPerMillisecond);
    }
    return median(times);
};

/**
 * The audit sink of lamassu's gates. A gate reports only writes around it and bypasses to it, and no case makes one, so
 * an entry is a mistake in a case: it is shown rather than swallowed.
 */
// eslint-disable-next-line no-console -- A gate's entry has to reach whoever runs the cases
export const audit = console.warn;

/**
 * One of two texts, for what a library did. What the library does decides which, so a text for what it doesn't do is
 * only shown if it changes: each library's tests take one side, and the libraries between them take both.
 *
 * @param isMet - whether the library did what the first text says
 * @param ifTrue - the text when it did
 * @param ifFalse - the text when it didn't
 * @returns the text
 */
export const either = (isMet: boolean, ifTrue: string, ifFalse: string): string =>
    isMet ? ifTrue : ifFalse;

/**
 * An error's message, for a cell.
 *
 * @param error - what was thrown
 * @returns its message, or the value itself
 */
export const messageOf = (error: unknown): string =>
    Error.isError(error) ? error.message : String(error);

/**
 * Runs a call that should be refused, for a cell to quote how it was. A call that isn't refused is a result too.
 *
 * @param call - what should be refused
 * @param describe - what to say of the error, its message by default
 * @returns what `describe` says of the error, or `null` when the call resolved
 */
export const refusalOf = async (
    call: () => Promise<unknown>,
    describe: (error: unknown) => string = messageOf
): Promise<string | null> => {
    try {
        await call();
        return null;
    } catch (error) {
        return describe(error);
    }
};

/**
 * A dataset's searches: each persona searching for each word.
 *
 * @param dataset - whose personas and words to pair
 * @returns each search
 */
export const searchesOf = (
    dataset: Dataset
): readonly { readonly persona: number; readonly word: string }[] =>
    dataset.personas.flatMap(persona => dataset.words.map(word => ({ persona, word })));

/**
 * How many newest matches a search returns.
 */
export const searchLimit = 20;

/**
 * How many documents a page holds when a library lists every one ada sees.
 */
export const listingPageSize = 100;

/**
 * How many documents a page holds in the queries-per-page case.
 */
export const costPageSize = 50;

/**
 * A case that runs on the context its library was started with.
 *
 * @param context - what it runs on
 * @param run - the case
 * @returns the case, ready for the report to run
 */
export const runOn =
    (
        context: CaseContext,
        run: (context: CaseContext) => Promise<Outcome>
    ): (() => Promise<Outcome>) =>
    async () =>
        run(context);
