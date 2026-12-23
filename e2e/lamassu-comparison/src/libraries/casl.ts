import type { MongoAbility } from '@casl/ability';
import type { CaseContext, JoinedRow, Library, Outcome, Run } from '#internal/cases.js';
import { AbilityBuilder, createMongoAbility, subject } from '@casl/ability';
import {
    decideReader,
    decideRows,
    either,
    joinOutcome,
    medianMicroseconds,
    rawJoinSql,
    runOn,
} from '#internal/cases.js';
import { documents, folders, users } from '#internal/seed.js';

/**
 * What the app loads about a reader to build its ability: the facts lamassu's viewer loaders load.
 */
interface Reader {
    readonly id: number;
    readonly workspaces: readonly number[];
    readonly sharedFolders: readonly number[];
}

/**
 * The demo policy's rules that the cases reach, as CASL conditions on a document the app has loaded, with its legal
 * hold copied onto it as `legalHold`: its author, members of its workspace and holders of a share of its folder read
 * it, unless it is held or archived; and the same may file it.
 *
 * @param reader - the reader's facts
 * @returns what the reader may do, by action
 */
const abilityOf = (reader: Reader): MongoAbility => {
    const { can, cannot, build } = new AbilityBuilder(createMongoAbility);
    for (const action of ['read', 'file']) {
        can(action, 'Document', { createdBy: reader.id });
        can(action, 'Document', { workspaceId: { $in: [...reader.workspaces] } });
        can(action, 'Document', { folderId: { $in: [...reader.sharedFolders] } });
        cannot(action, 'Document', { legalHold: true });
        cannot(action, 'Document', { archivedAt: { $ne: null } });
    }
    return build();
};

const ada: Reader = { id: users.ada, workspaces: [1], sharedFolders: [] };
const dee: Reader = { id: users.dee, workspaces: [], sharedFolders: [folders.shared] };

/**
 * The raw join's row, checked with `can('read', row)`.
 *
 * @param context - where it runs
 * @returns the titles the caller got
 */
const rawJoin = async ({ small }: CaseContext): Promise<Outcome> => {
    const { rows } = await small.database.pool.query<JoinedRow>(rawJoinSql);
    const ability = abilityOf(ada);
    const returned = rows
        .filter(row => ability.can('read', subject('Document', { ...row, legalHold: false })))
        .map(row => row.title);
    const outcome = joinOutcome(returned, rows[0]!.title);
    return {
        text: `${outcome.text}: it decides on the row it is handed`,
        result: outcome.result,
    };
};

/**
 * The held document, with its hold copied on, and with none copied on, as when the app's load of holds failed or was
 * never written: with the hold as a `cannot`, and as a condition of the `can`.
 *
 * @param context - where it runs
 * @returns whether each was allowed
 */
const denyFact = async ({ small }: CaseContext): Promise<Outcome> => {
    const { rows } = await small.database.pool.query<Record<string, unknown>>(
        'SELECT id, workspace_id AS "workspaceId", created_by AS "createdBy", folder_id AS "folderId", archived_at AS "archivedAt" FROM documents WHERE id = $1',
        [documents.held]
    );
    const ability = abilityOf(ada);
    const { can, build } = new AbilityBuilder(createMongoAbility);
    can('read', 'Document', { workspaceId: { $in: [...ada.workspaces] }, legalHold: false });
    const requiring = build();
    const result = {
        holdLoaded: ability.can('read', subject('Document', { ...rows[0], legalHold: true })),
        holdMissing: ability.can('read', subject('Document', { ...rows[0] })),
        holdMissingRequired: requiring.can('read', subject('Document', { ...rows[0] })),
    };
    const required = either(result.holdMissingRequired, 'allows', 'denies');
    return {
        text: either(
            result.holdMissing,
            `Allows: a missing \`legalHold\` doesn’t match \`cannot(…, { legalHold: true })\`. With \`legalHold: false\` a condition of the \`can\` instead, which every \`can\` must then repeat, it ${required}`,
            'Denies'
        ),
        result,
    };
};

/**
 * Dee files the document in the folder above: `can('file', row)` on the row as it is, then `can('read', row)` on the
 * row as the write leaves it, which only the app can call.
 *
 * @param context - where it runs
 * @returns both answers
 */
const writeHides = async ({ small }: CaseContext): Promise<Outcome> => {
    const { rows } = await small.database.pool.query<Record<string, unknown>>(
        'SELECT id, workspace_id AS "workspaceId", created_by AS "createdBy", folder_id AS "folderId", archived_at AS "archivedAt" FROM documents WHERE id = $1',
        [documents.filed]
    );
    const before = { ...rows[0], legalHold: false };
    const ability = abilityOf(dee);
    const result = {
        fileAllowed: ability.can('file', subject('Document', before)),
        readAfter: ability.can(
            'read',
            subject('Document', { ...before, folderId: folders.unshared })
        ),
    };
    return {
        text: either(
            result.fileAllowed,
            `Allows: it checks the row as it is. Whether the writer can read it after (${either(result.readAfter, 'yes', 'no')}) is a second call, on the row as it will be, which is the app’s to make`,
            'Denies'
        ),
        result,
    };
};

/**
 * A request deciding the 50 rows: build the reader's ability, then `can('read', row)` on each, with its hold copied
 * on.
 *
 * @returns how many it saw
 */
const decideWithCasl = async (): Promise<number> => {
    const { can, cannot, build } = new AbilityBuilder(createMongoAbility);
    // A suspended reader would get no rules at all; this one isn't
    can('read', 'Document', { createdBy: decideReader.id });
    can('read', 'Document', { workspaceId: { $in: [...decideReader.workspaces] } });
    cannot('read', 'Document', { legalHold: true });
    const ability = build();
    return decideRows.filter(row => ability.can('read', subject('Document', { ...row }))).length;
};

/**
 * Requests timed for the median of the time-to-decide case.
 */
const timedRequests = 2000;

/**
 * Times {@link decideWithCasl}.
 *
 * @returns the median time of a request
 */
const decide = async (): Promise<Outcome> => {
    const visible = await decideWithCasl();
    const microseconds = await medianMicroseconds(decideWithCasl, timedRequests);
    return {
        text: `${Math.round(microseconds)} µs: build the ability, then \`can\` per row`,
        result: { visible, microseconds: Number(microseconds.toFixed(1)) },
    };
};

/**
 * CASL's `@casl/ability`, with Mongo-style conditions on rows the app loads and copies facts onto.
 */
export const caslLibrary: Library = {
    name: 'CASL',
    packageName: '@casl/ability',
    with: [],
    setup: '`createMongoAbility` per request, from the reader’s facts; each row carries the facts its conditions read, as the app copies them on.',
    service: null,
    start: async (context: CaseContext): Promise<Run> => ({
        cases: {
            'raw-join': runOn(context, rawJoin),
            'deny-fact': runOn(context, denyFact),
            'beyond-one-answer':
                'No listing of its own: `rulesToQuery` turns the rules into the app’s query, which the app pages',
            search: 'Decides on rows already loaded: the app filters the results, or writes the rules into its search query',
            'write-hides': runOn(context, writeHides),
            'queries-per-page': 'Loads nothing: every query is the app’s',
            'decide-50': decide,
        },
        close: async () => {},
    }),
};
