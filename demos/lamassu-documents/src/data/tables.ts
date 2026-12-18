import { bigint, boolean, integer, pgTable, text } from 'drizzle-orm/pg-core';

// The tables of schema.sql that the Drizzle module reads, with only the columns it reads. schema.sql is what the
// database holds; these describe it for the query builder. Each field is named as the policy names it, so a row Drizzle
// selects is already a row of the policy. Bigints are read as numbers: they are times in milliseconds.

export const users = pgTable('users', {
    id: integer().primaryKey(),
    suspended: boolean().notNull(),
});

export const memberships = pgTable('memberships', {
    userId: integer('user_id').notNull(),
    workspaceId: integer('workspace_id').notNull(),
});

export const orgAdmins = pgTable('org_admins', {
    userId: integer('user_id').notNull(),
    orgId: integer('org_id').notNull(),
});

export const workspaces = pgTable('workspaces', {
    id: integer().primaryKey(),
    orgId: integer('org_id').notNull(),
});

export const orgClosure = pgTable('org_closure', {
    ancestorId: integer('ancestor_id').notNull(),
    descendantId: integer('descendant_id').notNull(),
});

export const folders = pgTable('folders', {
    id: integer().primaryKey(),
    workspaceId: integer('workspace_id').notNull(),
});

export const folderClosure = pgTable('folder_closure', {
    ancestorId: integer('ancestor_id').notNull(),
    descendantId: integer('descendant_id').notNull(),
});

export const folderShares = pgTable('folder_shares', {
    folderId: integer('folder_id').notNull(),
    userId: integer('user_id').notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }),
});

export const documents = pgTable('documents', {
    id: integer().primaryKey(),
    workspaceId: integer('workspace_id').notNull(),
    orgId: integer('org_id').notNull(),
    recipientOrgId: integer('recipient_org_id'),
    folderId: integer('folder_id'),
    createdBy: integer('created_by').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    archivedAt: bigint('archived_at', { mode: 'number' }),
    title: text().notNull(),
});

export const docShares = pgTable('doc_shares', {
    documentId: integer('document_id').notNull(),
    userId: integer('user_id').notNull(),
    views: text().array().notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }),
});

export const legalHolds = pgTable('legal_holds', {
    documentId: integer('document_id').primaryKey(),
});
