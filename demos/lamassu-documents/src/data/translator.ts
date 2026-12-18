import type { PostgresBindings } from 'lamassu/postgres';
import type { DocumentsPolicy } from '#internal/lib/policy.js';
import { createPostgresTranslator } from 'lamassu/postgres';
import { documentsPolicy } from '#internal/lib/policy.js';

/**
 * Where each resource and relational fact is in `schema.sql`. A column not listed has its policy name. The relations
 * are the closures, share tables and workspaces the loaders read, so the SQL the translator writes selects what the gate decides.
 */
export const documentsBindings = {
    folder: {
        table: 'folders',
        columns: { workspaceId: 'workspace_id' },
        facts: {
            folderAncestors: {
                table: 'folder_closure',
                key: { id: 'descendant_id' },
                element: 'ancestor_id',
            },
        },
    },
    document: {
        table: 'documents',
        columns: {
            workspaceId: 'workspace_id',
            orgId: 'org_id',
            recipientOrgId: 'recipient_org_id',
            folderId: 'folder_id',
            createdBy: 'created_by',
            createdAt: 'created_at',
            archivedAt: 'archived_at',
        },
        facts: {
            orgAncestors: {
                table: 'org_closure',
                key: { orgId: 'descendant_id' },
                element: 'ancestor_id',
            },
            recipientAncestors: {
                table: 'org_closure',
                key: { recipientOrgId: 'descendant_id' },
                element: 'ancestor_id',
            },
            share: {
                table: 'doc_shares',
                key: { id: 'document_id' },
                subject: 'user_id',
                fields: { expiresAt: 'expires_at' },
            },
            legalHold: { table: 'legal_holds', key: { id: 'document_id' } },
            workspace: {
                table: 'workspaces',
                key: { workspaceId: 'id' },
                fields: { orgId: 'org_id' },
            },
        },
    },
} as const satisfies PostgresBindings<DocumentsPolicy>;

/**
 * Writes the policy's scopes as Postgres SQL, for both data modules.
 */
export const documentsTranslator = createPostgresTranslator(documentsPolicy, documentsBindings);
