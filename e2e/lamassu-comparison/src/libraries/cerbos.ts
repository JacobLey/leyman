import type {
    AddOrUpdatePoliciesRequest,
    CheckResourcesResult,
    Principal,
    Resource,
} from '@cerbos/core';
import type { CaseContext, JoinedRow, Library, Outcome, Run } from '#internal/cases.js';
import { Effect } from '@cerbos/core';
import { HTTP } from '@cerbos/http';
import {
    decideReader,
    decideRows,
    joinOutcome,
    medianMicroseconds,
    rawJoinSql,
} from '#internal/cases.js';
import { documents, folders, users } from '#internal/seed.js';

// Runs only against Cerbos's server, which only the report's Dagger run starts (`ComparisonReport` in
// `dagger/main.go`): never in `verify`, since another library's behaviour must never fail anything
/* c8 ignore start */

/**
 * The admin API's credentials: Cerbos's defaults, for a PDP that lives as long as the report run.
 */
const adminCredentials = { username: 'cerbos', password: 'cerbosAdmin' };

/**
 * The schema of a document's attributes, which the PDP enforces (`schema.enforcement: reject`): a request whose
 * resource lacks one it requires, such as `legalHold`, is denied with validation errors.
 */
const documentSchema = {
    type: 'object',
    properties: {
        workspaceId: { type: 'integer' },
        createdBy: { type: 'integer' },
        folderId: { type: ['integer', 'null'] },
        archived: { type: 'boolean' },
        legalHold: { type: 'boolean' },
    },
    required: ['workspaceId', 'createdBy', 'folderId', 'archived', 'legalHold'],
};

/**
 * The demo policy's rules that the cases reach, as a resource policy: its author, members of its workspace and
 * holders of a share of its folder read a document, unless it is held or archived; and the same may file it. Then the
 * time-to-decide case's policy, as a resource of its own kind with no schema.
 */
const policies: AddOrUpdatePoliciesRequest['policies'] = [
    {
        apiVersion: 'api.cerbos.dev/v1',
        resourcePolicy: {
            resource: 'document',
            version: 'default',
            schemas: { resourceSchema: { ref: 'cerbos:///document.json' } },
            rules: [
                {
                    name: 'reader',
                    actions: ['read', 'file'],
                    effect: Effect.ALLOW,
                    roles: ['user'],
                    condition: {
                        match: {
                            any: {
                                of: [
                                    { expr: 'R.attr.createdBy == P.attr.userId' },
                                    { expr: 'R.attr.workspaceId in P.attr.workspaces' },
                                    { expr: 'R.attr.folderId in P.attr.sharedFolders' },
                                ],
                            },
                        },
                    },
                },
                {
                    name: 'heldOrArchived',
                    actions: ['read', 'file'],
                    effect: Effect.DENY,
                    roles: ['user'],
                    condition: {
                        match: { expr: 'R.attr.legalHold == true || R.attr.archived == true' },
                    },
                },
            ],
        },
    },
    {
        apiVersion: 'api.cerbos.dev/v1',
        resourcePolicy: {
            resource: 'decide_document',
            version: 'default',
            rules: [
                {
                    name: 'reader',
                    actions: ['read'],
                    effect: Effect.ALLOW,
                    roles: ['user'],
                    condition: {
                        match: {
                            any: {
                                of: [
                                    { expr: 'R.attr.createdBy == P.attr.userId' },
                                    { expr: 'R.attr.workspaceId in P.attr.workspaces' },
                                ],
                            },
                        },
                    },
                },
                {
                    name: 'heldOrSuspended',
                    actions: ['read'],
                    effect: Effect.DENY,
                    roles: ['user'],
                    condition: {
                        match: { expr: 'R.attr.legalHold == true || P.attr.suspended == true' },
                    },
                },
            ],
        },
    },
];

const principalOf = (
    id: number,
    workspaces: readonly number[],
    sharedFolders: readonly number[]
): Principal => ({
    id: String(id),
    roles: ['user'],
    attr: { userId: id, workspaces: [...workspaces], sharedFolders: [...sharedFolders] },
});

interface DocumentFacts {
    readonly id: number;
    readonly workspaceId: number;
    readonly createdBy: number;
    readonly folderId: number | null;
    readonly archivedAt: number | null;
}

/**
 * A document as the app builds its resource from a row, with the hold it loaded, or none.
 *
 * @param row - the document's columns
 * @param legalHold - its hold, or `null` when the app's load of holds failed or was never written
 * @returns the Cerbos resource, with a `legalHold` attribute only when one is given
 */
const resourceOf = (row: DocumentFacts, legalHold: boolean | null): Resource => ({
    kind: 'document',
    id: String(row.id),
    attr: {
        workspaceId: row.workspaceId,
        createdBy: row.createdBy,
        folderId: row.folderId,
        archived: row.archivedAt !== null,
        ...(legalHold !== null && { legalHold }),
    },
});

/**
 * Requests timed for the median of the time-to-decide case: each is a call to the PDP.
 */
const timedRequests = 200;

const selectDocument = `SELECT id, workspace_id AS "workspaceId", created_by AS "createdBy", folder_id AS "folderId",
    archived_at::float8 AS "archivedAt" FROM documents WHERE id = $1`;

/**
 * Cerbos's PDP over HTTP, with schema enforcement set to reject, and the policies loaded through its admin API.
 */
export const cerbosLibrary: Library = {
    name: 'Cerbos',
    packageName: '@cerbos/http',
    with: [],
    setup: 'A PDP in Docker (in-memory SQLite store, admin API on) with `schema.enforcement: reject`, and a JSON schema on the document resource that requires every attribute the policy reads; resources built by the app from its rows and facts.',
    service: 'cerbos',
    start: async ({ small, services }: CaseContext): Promise<Run> => {
        const cerbos = new HTTP(services.cerbos!.url, { adminCredentials });
        await cerbos.addOrUpdateSchemas({
            schemas: [{ id: 'document.json', definition: documentSchema }],
        });
        await cerbos.addOrUpdatePolicies({ policies });
        const { pool } = small.database;
        const read = async (id: number): Promise<DocumentFacts> => {
            const { rows } = await pool.query<DocumentFacts>(selectDocument, [id]);
            return rows[0]!;
        };
        const ada = principalOf(users.ada, [1], []);
        const dee = principalOf(users.dee, [], [folders.shared]);
        const decidePrincipal: Principal = {
            id: String(decideReader.id),
            roles: ['user'],
            attr: {
                userId: decideReader.id,
                workspaces: [...decideReader.workspaces],
                suspended: decideReader.suspended,
            },
        };
        const decideFifty = async (): Promise<number> => {
            const response = await cerbos.checkResources({
                principal: decidePrincipal,
                resources: decideRows.map(row => ({
                    resource: {
                        kind: 'decide_document',
                        id: String(row.id),
                        attr: {
                            workspaceId: row.workspaceId,
                            createdBy: row.createdBy,
                            legalHold: row.legalHold,
                        },
                    },
                    actions: ['read'],
                })),
            });
            return response.results.filter(result => result.isAllowed('read') === true).length;
        };
        const rawJoin = async (): Promise<Outcome> => {
            const { rows } = await pool.query<JoinedRow>(rawJoinSql);
            const returned: string[] = [];
            for (const row of rows) {
                const decision = await cerbos.checkResource({
                    principal: ada,
                    resource: resourceOf(row, false),
                    actions: ['read'],
                });
                if (decision.isAllowed('read') === true) {
                    returned.push(row.title);
                }
            }
            const outcome = joinOutcome(returned, rows[0]!.title);
            return {
                text: `${outcome.text}: it decides on the attributes it is handed`,
                result: outcome.result,
            };
        };
        const denyFact = async (): Promise<Outcome> => {
            const row = await read(documents.held);
            const check = async (legalHold: boolean | null): Promise<CheckResourcesResult> =>
                cerbos.checkResource({
                    principal: ada,
                    resource: resourceOf(row, legalHold),
                    actions: ['read'],
                });
            const loaded = await check(true);
            const missing = await check(null);
            const result = {
                holdLoaded: loaded.isAllowed('read') ?? null,
                holdMissing: missing.isAllowed('read') ?? null,
                validationErrors: missing.validationErrors.map(({ message }) => message),
            };
            return {
                text:
                    result.holdMissing === true
                        ? 'Allows: the attribute is missing'
                        : 'Denies: the schema requires `legalHold`, and enforcement rejects a resource without it',
                result,
            };
        };
        const beyondOneAnswer = async (): Promise<Outcome> => {
            const plan = await cerbos.planResources({
                principal: ada,
                resource: { kind: 'document' },
                actions: ['read'],
            });
            return {
                text: `Returns a plan (\`${plan.kind}\`): a condition on the resource's attributes, which the app turns into its query and pages`,
                result: { kind: plan.kind },
            };
        };
        const writeHides = async (): Promise<Outcome> => {
            const before = await read(documents.filed);
            const file = await cerbos.checkResource({
                principal: dee,
                resource: resourceOf(before, false),
                actions: ['file'],
            });
            const after = await cerbos.checkResource({
                principal: dee,
                resource: resourceOf({ ...before, folderId: folders.unshared }, false),
                actions: ['read'],
            });
            const result = {
                file: file.isAllowed('file') ?? null,
                readAfter: after.isAllowed('read') ?? null,
            };
            const readAfter = result.readAfter === true ? 'yes' : 'no';
            return {
                text:
                    result.file === true
                        ? `Allows: it decides on the resource as it is. Whether the writer can read it after (${readAfter}) is a second check the app makes, or doesn’t`
                        : 'Denies',
                result,
            };
        };
        const decide = async (): Promise<Outcome> => {
            const visible = await decideFifty();
            const microseconds = await medianMicroseconds(decideFifty, timedRequests);
            return {
                text: `${Math.round(microseconds)} µs: one \`CheckResources\` call with the 50 rows, to a PDP on the same host`,
                result: { visible, microseconds: Number(microseconds.toFixed(1)) },
            };
        };
        return {
            cases: {
                'raw-join': rawJoin,
                'deny-fact': denyFact,
                'beyond-one-answer': beyondOneAnswer,
                search: 'Decides on resources the app builds from rows it already loaded: the app filters the results, or turns a plan into its search query',
                'write-hides': writeHides,
                'queries-per-page':
                    'Loads nothing: every query is the app’s, and each page adds a call to the PDP',
                'decide-50': decide,
            },
            close: async () => {},
        };
    },
};
// The end of what only the report's Dagger run reaches
/* c8 ignore stop */
