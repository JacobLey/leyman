import type { DocumentRow, DocumentsPolicy } from '@leyman/demo-lamassu-documents';
import type { GateOptions } from 'lamassu';
import {
    docShares,
    documentRows,
    folderClosure,
    folders,
    folderShares,
    legalHolds,
    memberships,
    NOW,
    orgAdmins,
    orgClosure,
    suspended,
    users,
} from '#test/helpers/seed.js';

type Principal = GateOptions<DocumentsPolicy>['principal'];

const isActive = (expiresAt: number | null): boolean => expiresAt === null || expiresAt > NOW;

/**
 * Whether a user may see a document's envelope, written from the policy's prose rather than its rules: the reference
 * model `compareWithReference` holds the gate to.
 *
 * @param subject - the user who reads
 * @param options - what the principal may follow
 * @param options.throughFolders - whether it may see a document through its folder, which an agent scoped to
 * documents may not
 * @returns the model, for each document
 */
const userSees =
    (subject: number, { throughFolders }: { readonly throughFolders: boolean }) =>
    (row: DocumentRow): boolean => {
        if (suspended.has(subject) || row.archivedAt !== null || legalHolds.has(row.id)) {
            return false;
        }
        const workspaces = new Set(
            memberships.filter(([user]) => user === subject).map(([, workspace]) => workspace)
        );
        const administered = new Set(
            orgAdmins.filter(([user]) => user === subject).map(([, org]) => org)
        );
        const isUnderAdmin = (org: number | null): boolean =>
            orgClosure.some(
                ([ancestor, descendant]) => descendant === org && administered.has(ancestor)
            );
        const share = docShares.find(
            ({ documentId, userId }) => documentId === row.id && userId === subject
        );
        const sharedFolders = new Set(
            folderShares
                .filter(({ userId, expiresAt }) => userId === subject && isActive(expiresAt))
                .map(({ folderId }) => folderId)
        );
        const isFolderVisible =
            row.folderId !== null &&
            (workspaces.has(folders.get(row.folderId)!.workspaceId) ||
                folderClosure.some(
                    ([ancestor, descendant]) =>
                        descendant === row.folderId && sharedFolders.has(ancestor)
                ));
        return (
            row.createdBy === subject ||
            workspaces.has(row.workspaceId) ||
            isUnderAdmin(row.orgId) ||
            isUnderAdmin(row.recipientOrgId) ||
            (share !== undefined &&
                share.views.includes('envelope') &&
                isActive(share.expiresAt)) ||
            (throughFolders && isFolderVisible)
        );
    };

/**
 * The principals every test checks, by label: each user, an agent acting for dee with only documents in its scope,
 * and a support tool that may see everything the deny rules leave. Each with its reference model, and the documents
 * it may see.
 */
export const principals: readonly {
    readonly label: string;
    readonly principal: Principal;
    readonly reference: (row: DocumentRow) => boolean;
    readonly visibleIds: readonly number[];
}[] = (
    [
        ...Object.entries(users).map(([label, id]) => ({
            label,
            principal: { kind: 'user', id } as const,
            reference: userSees(id, { throughFolders: true }),
        })),
        {
            label: "dee's agent",
            principal: {
                kind: 'delegated',
                user: users.dee,
                agent: 'summarizer',
                scope: ['document.envelope'],
            },
            reference: userSees(users.dee, { throughFolders: false }),
        },
        {
            label: 'support',
            principal: {
                kind: 'unbounded-service',
                name: 'support',
                reason: 'a support ticket',
                scope: ['document.envelope', 'folder.envelope'],
            },
            reference: (row: DocumentRow) => row.archivedAt === null && !legalHolds.has(row.id),
        },
    ] satisfies readonly {
        readonly label: string;
        readonly principal: Principal;
        readonly reference: (row: DocumentRow) => boolean;
    }[]
).map(entry => ({
    ...entry,
    visibleIds: documentRows.filter(row => entry.reference(row)).map(row => row.id),
}));
