import { documentsSchema } from '@leyman/demo-lamassu-documents';
import { buildPolicy } from 'lamassu';

/**
 * The demo's documents policy for reads, word for word, with writes of its own for the write case: whoever sees a
 * document (a member of its workspace, or a holder of a share of its folder) may file it in another folder, and the
 * op keeps the document visible to its writer. The demo lets only members file, and members see every folder of their
 * workspace, so none of its writes can hide a document from its writer.
 */
export const writePolicy = buildPolicy(documentsSchema, {
    folder: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                    $.rule(
                        'sharedFolder',
                        $.intersects($.fact('folderAncestors'), $.fact('sharedFolders'))
                    ),
                ],
                deny: [$.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' })],
            },
        },
    }),
    document: $ => {
        const withShare = $.not($.isNull($.fact('share')));
        const forEnvelope = $.in('envelope', $.field('share', 'views'));
        const expiresAt = $.field('share', 'expiresAt');
        const unexpired = $.or($.isNull(expiresAt), $.gt(expiresAt, $.now()));
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const orgAdmin = $.rule(
            'orgAdmin',
            $.intersects($.fact('orgAncestors'), $.fact('adminOrgs'))
        );
        const whenArchived = $.not($.isNull($.col('archivedAt')));
        const withFolder = $.not($.isNull($.col('folderId')));
        const inVisibleFolder = $.rule(
            'inVisibleFolder',
            $.visible('folder.envelope', ['folderId'])
        );
        return {
            views: {
                envelope: {
                    allow: [
                        author,
                        member,
                        orgAdmin,
                        $.rule(
                            'recipientAdmin',
                            $.intersects($.fact('recipientAncestors'), $.fact('adminOrgs'))
                        ),
                        $.rule('shared', $.and(withShare, forEnvelope, unexpired)),
                        inVisibleFolder,
                    ],
                    deny: [
                        $.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' }),
                        $.rule('archived', whenArchived, {
                            reason: 'archived',
                        }),
                        $.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' }),
                    ],
                },
            },
            writes: {
                target: 'envelope',
                // Any folder: a reference runs only for a new folder that isn't null, so this holds for every one. The
                // demo's restricts it to folders the writer sees; here the move is left to `keepsVisible` alone, as
                // ZenStack's `post-update` rule and row-level security's policy check the row as written
                references: {
                    folderId: {
                        allow: [$.rule('anyFolder', withFolder)],
                    },
                },
                groups: {
                    content: { columns: ['title'], rules: { allow: [author, member] } },
                    filing: { columns: ['folderId'], rules: { allow: [member, inVisibleFolder] } },
                    archive: { columns: ['archivedAt'], rules: { allow: [orgAdmin] } },
                },
                // No creates or deletes: the case only files
                create: { rules: { allow: [] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member, orgAdmin, inVisibleFolder] },
                delete: { allow: [] },
                ops: {
                    file: { groups: ['filing'], after: { keepsVisible: 'envelope' } },
                },
            },
        };
    },
});
