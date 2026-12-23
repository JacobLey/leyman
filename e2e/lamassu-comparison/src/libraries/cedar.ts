import type { AuthorizationAnswer, EntityJson, Schema } from '@cedar-policy/cedar-wasm/nodejs';
import type { CaseContext, JoinedRow, Library, Outcome, Run } from '#internal/cases.js';
import { deepStrictEqual } from 'node:assert/strict';
import {
    isAuthorized,
    preparsePolicySet,
    preparseSchema,
    statefulIsAuthorized,
} from '@cedar-policy/cedar-wasm/nodejs';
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
 * The demo policy's rules that the cases reach, in Cedar: its author, members of its workspace and holders of a share
 * of its folder read a document, unless it is held or archived; and the same may file it.
 */
const policies = {
    staticPolicies: `
permit (principal, action in [Action::"read", Action::"file"], resource)
when {
    resource.createdBy == principal.userId ||
    principal.workspaces.contains(resource.workspace) ||
    (resource has folder && principal.sharedFolders.contains(resource.folder))
};
forbid (principal, action in [Action::"read", Action::"file"], resource)
when { resource.legalHold || resource.archived };`,
};

const actions = {
    read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Document'] } },
    file: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Document'] } },
};

const longSet = { type: 'Set', element: { type: 'Long' } } as const;
const userShape = {
    type: 'Record',
    attributes: {
        userId: { type: 'Long' },
        workspaces: longSet,
        sharedFolders: longSet,
    },
} as const;

/**
 * The schema every request is validated against: an entity missing an attribute the schema requires, such as
 * `legalHold`, fails the request.
 */
const schema: Schema = {
    '': {
        entityTypes: {
            User: { shape: userShape },
            Document: {
                shape: {
                    type: 'Record',
                    attributes: {
                        workspace: { type: 'Long' },
                        createdBy: { type: 'Long' },
                        folder: { type: 'Long', required: false },
                        archived: { type: 'Boolean' },
                        legalHold: { type: 'Boolean' },
                    },
                },
            },
        },
        actions,
    },
};

/**
 * The other way to model a hold: the document is a member of a `Hold` entity, which the schema can't require.
 */
const heldInGroup = {
    policies: {
        staticPolicies: `
permit (principal, action == Action::"read", resource)
when { principal.workspaces.contains(resource.workspace) };
forbid (principal, action == Action::"read", resource) when { resource in Hold::"legal" };`,
    },
    schema: {
        '': {
            entityTypes: {
                User: { shape: userShape },
                Hold: {},
                Document: {
                    memberOfTypes: ['Hold'],
                    shape: { type: 'Record', attributes: { workspace: { type: 'Long' } } },
                },
            },
            actions: { read: actions.read },
        },
    } satisfies Schema,
};

interface DocumentFacts {
    readonly id: number;
    readonly workspaceId: number;
    readonly createdBy: number;
    readonly folderId: number | null;
    readonly archivedAt: number | null;
}

const userEntity = (
    id: number,
    workspaces: readonly number[],
    sharedFolders: readonly number[]
): EntityJson => ({
    uid: { type: 'User', id: String(id) },
    attrs: { userId: id, workspaces: [...workspaces], sharedFolders: [...sharedFolders] },
    parents: [],
});

/**
 * A document as the app builds its entity from a row, with the hold it loaded, or none.
 *
 * @param row - the document's columns
 * @param legalHold - its hold, or `null` when the app's load of holds failed or was never written
 * @returns the Cedar entity, with a `legalHold` attribute only when one is given
 */
const documentEntity = (row: DocumentFacts, legalHold: boolean | null): EntityJson => ({
    uid: { type: 'Document', id: String(row.id) },
    attrs: {
        workspace: row.workspaceId,
        createdBy: row.createdBy,
        ...(row.folderId !== null && { folder: row.folderId }),
        archived: row.archivedAt !== null,
        ...(legalHold !== null && { legalHold }),
    },
    parents: [],
});

/**
 * Asks Cedar, validating the request and entities against the schema.
 *
 * @param action - `read` or `file`
 * @param principal - the user's entity
 * @param resource - the document's entity
 * @returns the decision, or why the request failed
 */
const decide = (action: string, principal: EntityJson, resource: EntityJson): string => {
    const answer: AuthorizationAnswer = isAuthorized({
        principal: principal.uid,
        action: { type: 'Action', id: action },
        resource: resource.uid,
        context: {},
        validateRequest: true,
        entities: [principal, resource],
        policies,
        schema,
    });
    return answer.type === 'success'
        ? answer.response.decision
        : `failure: ${answer.errors.map(({ message }) => message).join('; ')}`;
};

const selectDocument = `SELECT id, workspace_id AS "workspaceId", created_by AS "createdBy", folder_id AS "folderId",
    archived_at::float8 AS "archivedAt" FROM documents WHERE id = $1`;

/**
 * The raw join's row, as the entity of the document it names.
 *
 * @param context - where it runs
 * @returns the titles the caller got
 */
const rawJoin = async ({ small }: CaseContext): Promise<Outcome> => {
    const { rows } = await small.database.pool.query<JoinedRow>(rawJoinSql);
    const ada = userEntity(users.ada, [1], []);
    const returned = rows
        .filter(row => decide('read', ada, documentEntity(row, false)) === 'allow')
        .map(row => row.title);
    const outcome = joinOutcome(returned, rows[0]!.title);
    return {
        text: `${outcome.text}: it decides on the entity it is handed`,
        result: outcome.result,
    };
};

/**
 * The held document with no `legalHold` attribute, which the schema requires; and in the group model, without the
 * edge to its hold.
 *
 * @param context - where it runs
 * @returns each decision
 */
const denyFact = async ({ small }: CaseContext): Promise<Outcome> => {
    const { rows } = await small.database.pool.query<DocumentFacts>(selectDocument, [
        documents.held,
    ]);
    const row = rows[0]!;
    const ada = userEntity(users.ada, [1], []);
    const inGroup = isAuthorized({
        principal: { type: 'User', id: String(users.ada) },
        action: { type: 'Action', id: 'read' },
        resource: { type: 'Document', id: String(row.id) },
        context: {},
        ...heldInGroup,
        validateRequest: true,
        // The edge to Hold::"legal" wasn't loaded
        entities: [
            ada,
            { uid: { type: 'Hold', id: 'legal' }, attrs: {}, parents: [] },
            {
                uid: { type: 'Document', id: String(row.id) },
                attrs: { workspace: row.workspaceId },
                parents: [],
            },
        ],
    });
    const result = {
        holdLoaded: decide('read', ada, documentEntity(row, true)),
        attributeMissing: decide('read', ada, documentEntity(row, null)),
        edgeMissing: (inGroup as { response?: { decision: string } }).response?.decision,
    };
    const attributeText = either(
        result.attributeMissing.startsWith('failure'),
        'Fails closed when the `legalHold` attribute is missing: the schema requires it',
        `Decides “${result.attributeMissing}” when the \`legalHold\` attribute is missing`
    );
    return {
        text: `${attributeText}. A hold modeled as a parent entity whose edge wasn’t loaded: ${String(result.edgeMissing)}, since a schema can’t require an edge`,
        result,
    };
};

/**
 * Dee files the document in the folder above: `file` on the entity as it is, then `read` on the entity as the write
 * leaves it, which only the app can ask.
 *
 * @param context - where it runs
 * @returns both decisions
 */
const writeHides = async ({ small }: CaseContext): Promise<Outcome> => {
    const { rows } = await small.database.pool.query<DocumentFacts>(selectDocument, [
        documents.filed,
    ]);
    const dee = userEntity(users.dee, [], [folders.shared]);
    const before = rows[0]!;
    const result = {
        file: decide('file', dee, documentEntity(before, false)),
        readAfter: decide(
            'read',
            dee,
            documentEntity({ ...before, folderId: folders.unshared }, false)
        ),
    };
    return {
        text: either(
            result.file === 'allow',
            `Allows: it decides on the entity as it is. Whether the writer can read it after (${result.readAfter}) is a second request, on the entity as it will be, or a rule on the new folder passed in the request’s context: either is the app’s to write`,
            `Decides “${result.file}”`
        ),
        result,
    };
};

/**
 * The time-to-decide case's policy in Cedar, parsed once, as a long-running app would hold it.
 */
const decidePolicySet = 'decide';
const decideSchemaName = 'decide';
/**
 * Parses the time-to-decide case's policies and schema, under the names its requests use.
 *
 * @throws {Error} An `AssertionError`, when either fails to parse
 */
const prepareDecide = (): void => {
    const parsed = [
        preparsePolicySet(decidePolicySet, {
            staticPolicies: `
permit (principal, action == Action::"read", resource)
when { resource.createdBy == principal.userId || principal.workspaces.contains(resource.workspace) };
forbid (principal, action == Action::"read", resource) when { resource.legalHold || principal.suspended };`,
        }),
        preparseSchema(decideSchemaName, {
            '': {
                entityTypes: {
                    User: {
                        shape: {
                            type: 'Record',
                            attributes: {
                                userId: { type: 'Long' },
                                workspaces: longSet,
                                suspended: { type: 'Boolean' },
                            },
                        },
                    },
                    Document: {
                        shape: {
                            type: 'Record',
                            attributes: {
                                workspace: { type: 'Long' },
                                createdBy: { type: 'Long' },
                                legalHold: { type: 'Boolean' },
                            },
                        },
                    },
                },
                actions: { read: actions.read },
            },
        }),
    ];
    deepStrictEqual(parsed, [{ type: 'success' }, { type: 'success' }]);
};

/**
 * A request deciding the 50 rows: one call per row on the parsed policies, validated against the parsed schema.
 *
 * @returns how many it saw
 */
const decideWithCedar = async (): Promise<number> => {
    const reader: EntityJson = {
        uid: { type: 'User', id: String(decideReader.id) },
        attrs: {
            userId: decideReader.id,
            workspaces: [...decideReader.workspaces],
            suspended: decideReader.suspended,
        },
        parents: [],
    };
    let visible = 0;
    for (const row of decideRows) {
        const answer = statefulIsAuthorized({
            principal: { type: 'User', id: String(decideReader.id) },
            action: { type: 'Action', id: 'read' },
            resource: { type: 'Document', id: String(row.id) },
            context: {},
            preparsedPolicySetId: decidePolicySet,
            preparsedSchemaName: decideSchemaName,
            validateRequest: true,
            entities: [
                reader,
                {
                    uid: { type: 'Document', id: String(row.id) },
                    attrs: {
                        workspace: row.workspaceId,
                        createdBy: row.createdBy,
                        legalHold: row.legalHold,
                    },
                    parents: [],
                },
            ],
        });
        visible += Number(
            (answer as { response?: { decision: string } }).response?.decision === 'allow'
        );
    }
    return visible;
};

/**
 * Requests timed for the median of the time-to-decide case.
 */
const timedRequests = 500;

/**
 * Times {@link decideWithCedar}.
 *
 * @returns the median time of a request
 */
const decideFifty = async (): Promise<Outcome> => {
    prepareDecide();
    const visible = await decideWithCedar();
    const microseconds = await medianMicroseconds(decideWithCedar, timedRequests);
    return {
        text: `${Math.round(microseconds)} µs: a request per row, on policies and a schema parsed once`,
        result: { visible, microseconds: Number(microseconds.toFixed(1)) },
    };
};

/**
 * Cedar's WebAssembly build, with every request validated against a schema: its fair setup, which fails closed on a
 * missing attribute.
 */
export const cedarLibrary: Library = {
    name: 'Cedar',
    packageName: '@cedar-policy/cedar-wasm',
    with: [],
    setup: 'Every request validated against a schema (`validateRequest: true`), with the entities the app builds from its rows and facts.',
    service: null,
    start: async (context: CaseContext): Promise<Run> => ({
        cases: {
            'raw-join': runOn(context, rawJoin),
            'deny-fact': runOn(context, denyFact),
            'beyond-one-answer':
                'No listing of its own: `isAuthorizedPartial` leaves the resource unknown and returns residual policies, which the app turns into its query and pages',
            search: 'Decides on entities the app builds from rows it already loaded: the app filters the results, or turns residual policies into its search query',
            'write-hides': runOn(context, writeHides),
            'queries-per-page': 'Loads nothing: every query is the app’s',
            'decide-50': decideFifty,
        },
        close: async () => {},
    }),
};
