import type { ClientWriteRequest, RelationMetadata } from '@openfga/sdk';
import type { CaseContext, JoinedRow, Library, Outcome, Run } from '#internal/cases.js';
import { randomBytes } from 'node:crypto';
import { OpenFgaClient } from '@openfga/sdk';
import {
    decideReader,
    decideRows,
    joinOutcome,
    medianMicroseconds,
    rawJoinSql,
} from '#internal/cases.js';
import { adaVisible, documents, folders, users } from '#internal/seed.js';

// Runs only against OpenFGA's server, which only the report's Dagger run starts (`ComparisonReport` in
// `dagger/main.go`): never in `verify`, since another library's behaviour must never fail anything
/* c8 ignore start */

type TupleKey = NonNullable<ClientWriteRequest['writes']>[number];

const direct = (type: string, isWildcard = false): RelationMetadata => ({
    directly_related_user_types: [isWildcard ? { type, wildcard: {} } : { type }],
});

/**
 * The demo policy's rules that the cases reach, as an authorization model: a document's author, sharees, members of
 * its workspace and viewers of its folder view it, unless it is held; and its viewers may file it.
 */
const model = {
    schema_version: '1.1',
    type_definitions: [
        { type: 'user' },
        {
            type: 'workspace',
            relations: { member: { this: {} } },
            metadata: { relations: { member: direct('user') } },
        },
        {
            type: 'folder',
            relations: { viewer: { this: {} } },
            metadata: { relations: { viewer: direct('user') } },
        },
        {
            type: 'document',
            relations: {
                workspace: { this: {} },
                folder: { this: {} },
                author: { this: {} },
                sharee: { this: {} },
                held: { this: {} },
                viewer: {
                    difference: {
                        base: {
                            union: {
                                child: [
                                    { computedUserset: { relation: 'author' } },
                                    { computedUserset: { relation: 'sharee' } },
                                    {
                                        tupleToUserset: {
                                            tupleset: { relation: 'workspace' },
                                            computedUserset: { relation: 'member' },
                                        },
                                    },
                                    {
                                        tupleToUserset: {
                                            tupleset: { relation: 'folder' },
                                            computedUserset: { relation: 'viewer' },
                                        },
                                    },
                                ],
                            },
                        },
                        subtract: { computedUserset: { relation: 'held' } },
                    },
                },
                can_file: { computedUserset: { relation: 'viewer' } },
            },
            metadata: {
                relations: {
                    workspace: direct('workspace'),
                    folder: direct('folder'),
                    author: direct('user'),
                    sharee: direct('user'),
                    held: direct('user', true),
                },
            },
        },
    ],
};

/**
 * The tuples of the small dataset that the cases read, and of the time-to-decide case: memberships, the folder share,
 * and each document's workspace, folder and author. No hold is written: the deny case writes its own.
 *
 * @returns what the app writes to OpenFGA before the cases run
 */
const tuples = (): TupleKey[] => [
    { user: `user:${users.ada}`, relation: 'member', object: 'workspace:1' },
    { user: `user:${users.dee}`, relation: 'viewer', object: `folder:${folders.shared}` },
    { user: 'folder:22', relation: 'folder', object: `document:${documents.filed}` },
    { user: 'workspace:2', relation: 'workspace', object: `document:${documents.filed}` },
    { user: 'workspace:3', relation: 'workspace', object: `document:${documents.hidden}` },
    // Every document of workspace 1 that ada sees: the first 1,500
    ...Array.from(
        { length: adaVisible },
        (_, index): TupleKey => ({
            user: 'workspace:1',
            relation: 'workspace',
            object: `document:${documents.visible + index}`,
        })
    ),
    { user: 'workspace:1', relation: 'workspace', object: `document:${documents.held}` },
    ...decideReader.workspaces.map(
        (workspace): TupleKey => ({
            user: `user:decide-${decideReader.id}`,
            relation: 'member',
            object: `workspace:decide-${workspace}`,
        })
    ),
    ...decideRows.flatMap((row): TupleKey[] => [
        {
            user: `workspace:decide-${row.workspaceId}`,
            relation: 'workspace',
            object: `document:decide-${row.id}`,
        },
        {
            user: `user:decide-${row.createdBy}`,
            relation: 'author',
            object: `document:decide-${row.id}`,
        },
    ]),
];

/**
 * Random bytes in a store's name, so runs never share one.
 */
const storeSuffixBytes = 4;
/**
 * The most tuples the server takes in a write.
 */
const tuplesPerWrite = 100;
/**
 * Requests timed for the median of the time-to-decide case: each is a call to the server.
 */
const timedRequests = 200;

/**
 * OpenFGA's server over HTTP, with an in-memory store of its own per run.
 */
export const openfgaLibrary: Library = {
    name: 'OpenFGA',
    packageName: '@openfga/sdk',
    with: [],
    setup: 'The server in Docker with an in-memory datastore and its default limits (`ListObjects` returns at most 1,000 objects), a store per run, and the app writing a tuple for each relation the cases read.',
    service: 'openfga',
    start: async ({ small, services }: CaseContext): Promise<Run> => {
        const apiUrl = services.openfga!.url;
        const storeClient = new OpenFgaClient({ apiUrl });
        const { id: storeId } = await storeClient.createStore({
            name: `lamassu-comparison-${randomBytes(storeSuffixBytes).toHex()}`,
        });
        const modelClient = new OpenFgaClient({ apiUrl, storeId });
        const { authorization_model_id: authorizationModelId } =
            await modelClient.writeAuthorizationModel(model);
        const fga = new OpenFgaClient({ apiUrl, storeId, authorizationModelId });
        const all = tuples();
        for (let start = 0; start < all.length; start += tuplesPerWrite) {
            await fga.writeTuples(all.slice(start, start + tuplesPerWrite));
        }
        const isRelated = async (
            user: number | string,
            relation: string,
            object: string
        ): Promise<boolean> => {
            const { allowed } = await fga.check({ user: `user:${user}`, relation, object });
            return allowed === true;
        };
        const decideFifty = async (): Promise<number> => {
            const { result } = await fga.batchCheck({
                checks: decideRows.map(row => ({
                    user: `user:decide-${decideReader.id}`,
                    relation: 'viewer',
                    object: `document:decide-${row.id}`,
                    correlationId: `row-${row.id}`,
                })),
            });
            return result.filter(({ allowed }) => allowed).length;
        };
        const rawJoin = async (): Promise<Outcome> => {
            const { rows } = await small.database.pool.query<JoinedRow>(rawJoinSql);
            const returned: string[] = [];
            for (const row of rows) {
                if (await isRelated(users.ada, 'viewer', `document:${row.id}`)) {
                    returned.push(row.title);
                }
            }
            const outcome = joinOutcome(returned, rows[0]!.title);
            return {
                text: `${outcome.text}: it checks the key, so the row's other columns are never looked at`,
                result: outcome.result,
            };
        };
        const denyFact = async (): Promise<Outcome> => {
            const object = `document:${documents.held}`;
            const isHoldMissing = await isRelated(users.ada, 'viewer', object);
            await fga.writeTuples([{ user: 'user:*', relation: 'held', object }]);
            const isHoldWritten = await isRelated(users.ada, 'viewer', object);
            return {
                text: isHoldMissing
                    ? 'Allows: a hold whose tuple wasn’t written reads as no hold'
                    : 'Denies',
                result: { holdMissing: isHoldMissing, holdWritten: isHoldWritten },
            };
        };
        const beyondOneAnswer = async (): Promise<Outcome> => {
            const request = { user: `user:${users.ada}`, relation: 'viewer', type: 'document' };
            const listed = await fga.listObjects(request);
            const streamedObjects = await Array.fromAsync(fga.streamedListObjects(request));
            const streamed = streamedObjects.length;
            const ids = listed.objects.map(object => Number(object.split(':', 2)[1]));
            const isNewestFirst = ids.every((id, index) => index === 0 || ids[index - 1]! > id);
            const result = {
                visible: adaVisible,
                returned: listed.objects.length,
                responseKeys: Object.keys(listed),
                isNewestFirst,
                streamed,
            };
            const order = isNewestFirst ? 'newest first' : 'in no order the app chose';
            return {
                text: `\`ListObjects\` returns ${result.returned.toLocaleString('en-US')} of ${adaVisible.toLocaleString('en-US')}, ${order}, and nothing in the response says it stopped short (its only key is \`${result.responseKeys.join('`, `')}\`). \`StreamedListObjects\` returns ${streamed.toLocaleString('en-US')}, unordered and unpaged`,
                result,
            };
        };
        const writeHides = async (): Promise<Outcome> => {
            const isFile = await isRelated(users.dee, 'can_file', `document:${documents.filed}`);
            return {
                text: isFile
                    ? 'Allows: it decides on the tuples as they are. The move is the app’s to write to both the database and the tuples, and whether the writer still views it is a second check'
                    : 'Denies',
                result: { file: isFile },
            };
        };
        const decide = async (): Promise<Outcome> => {
            const visible = await decideFifty();
            const microseconds = await medianMicroseconds(decideFifty, timedRequests);
            return {
                text: `${Math.round(microseconds)} µs: one \`BatchCheck\` call with the 50 rows, to a server on the same host`,
                result: { visible, microseconds: Number(microseconds.toFixed(1)) },
            };
        };
        return {
            cases: {
                'raw-join': rawJoin,
                'deny-fact': denyFact,
                'beyond-one-answer': beyondOneAnswer,
                search: 'Checks keys, not rows: the app searches, then checks each result (`BatchCheck`), or lists every object the user may view and passes them to the query',
                'write-hides': writeHides,
                'queries-per-page':
                    'Loads nothing from the app’s database: every query is the app’s, and each page adds a call to OpenFGA',
                'decide-50': decide,
            },
            close: async () => {
                await fga.deleteStore();
            },
        };
    },
};
// The end of what only the report's Dagger run reaches
/* c8 ignore stop */
