import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { analyze } from '#internal/lib/analyze.js';
import { describeCompiled } from '#internal/lib/describe.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';
import { setAt } from '#test/helpers/pointer.js';

suite('describeCompiled', () => {
    test('Describes what the analyzer derived, as plain data', () => {
        const description = describeCompiled(analyze(domainDocument, {}));
        // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is the assertion: the description must survive serialization, which structuredClone doesn't check
        expect(JSON.parse(JSON.stringify(description))).to.deep.equal(description);
        expect(description.required).to.deep.equal({
            viewerFacts: ['suspended'],
            rowFacts: { document: ['legalHold'] },
            loaders: [],
        });
        expect(description.delegationDepth).to.equal(1);
        expect(description.resources.folder?.tiers).to.deep.equal([
            { tier: 1, kind: 'viewer', name: 'memberWorkspaces', readByDeny: false },
            { tier: 2, kind: 'viewer', name: 'adminOrgs', readByDeny: false },
            { tier: 3, kind: 'viewer', name: 'suspended', readByDeny: true },
            {
                tier: 4,
                kind: 'row',
                name: 'orgAncestors',
                key: ['orgId'],
                relation: 'key',
                readByDeny: false,
            },
        ]);
        expect(description.resources.document?.tiers.map(tier => tier.name)).to.deep.equal([
            'memberWorkspaces',
            'adminOrgs',
            'suspended',
            'share',
            'orgAncestors',
            'legalHold',
            'visible(folder.envelope, via folderId)',
        ]);
        expect(description.resources.attachment?.tiers).to.deep.equal([
            {
                tier: 1,
                kind: 'visible',
                name: 'visible(document.body, via documentId)',
                view: 'document.body',
                via: ['documentId'],
                self: false,
                readByDeny: false,
            },
        ]);
        expect(description.resources.attachment?.views.content).to.deep.equal({
            columns: ['id', 'documentId', 'filename'],
            allow: [
                {
                    name: 'documentBody',
                    tier: 1,
                    columns: ['documentId'],
                    copySafe: true,
                    code: false,
                    scope: { exact: true, widened: [] },
                },
            ],
            deny: [
                {
                    name: 'malware',
                    tier: 0,
                    columns: ['malware'],
                    copySafe: false,
                    code: false,
                    scope: { exact: true, widened: [] },
                },
            ],
            boundary: [
                {
                    name: 'documentBody',
                    tier: 1,
                    columns: ['documentId'],
                    copySafe: true,
                    code: false,
                    scope: { exact: true, widened: [] },
                },
            ],
            scope: {
                user: { exact: true, widened: [] },
                service: { exact: true, widened: [] },
                unboundedService: { exact: true, widened: [] },
            },
        });
        expect(
            description.resources.document?.views.envelope?.boundary.map(rule => rule.name)
        ).to.deep.equal(['author', 'member', 'orgMember']);
        expect(
            description.resources.document?.views.body?.boundary.map(rule => rule.name)
        ).to.deep.equal(['author', 'member']);
    });

    test('Describes where a scope is widened, for the rule and for each view reaching it', () => {
        let document = copyDocument();
        const at = '/resources/folder';
        for (const [pointer, value] of [
            [`${at}/views/envelope/allow/2`, { name: 'coded', condition: { code: 'isPublic' } }],
            [`${at}/code/0`, { name: 'isPublic', columns: ['name'], facts: [] }],
            [`${at}/facts/1`, { name: 'tags', key: ['id'], type: 'set<string>' }],
            [
                `${at}/views/envelope/deny/1`,
                {
                    name: 'tagged',
                    condition: { intersects: [{ fact: 'tags' }, { literal: ['secret'] }] },
                },
            ],
        ] as const) {
            document = setAt(document, pointer, value);
        }
        const description = describeCompiled(
            analyze(document as never, { folder: { isPublic: () => true } })
        );
        const envelope = description.resources.folder?.views.envelope;
        expect(envelope?.allow.map(rule => rule.scope)).to.deep.equal([
            { exact: true, widened: [] },
            { exact: true, widened: [] },
            {
                exact: false,
                widened: [
                    { path: '/resources/folder/views/envelope/allow/2/condition', reason: 'code' },
                ],
            },
        ]);
        expect(description.resources.document?.views.envelope?.scope.user).to.deep.equal({
            exact: false,
            widened: [
                {
                    path: '/resources/folder/views/envelope/deny/1/condition',
                    reason: 'opaque-fact',
                },
                { path: '/resources/folder/views/envelope/allow/2/condition', reason: 'code' },
            ],
        });
        expect(description.resources.document?.views.envelope?.scope.service).to.deep.equal({
            exact: true,
            widened: [],
        });
    });

    test('Widens a comparison of two row facts, or of one set fact with itself, but not of one record', () => {
        let document = copyDocument();
        const at = '/resources/document/views/envelope';
        for (const [pointer, value] of [
            [
                `${at}/allow/4`,
                {
                    name: 'twoFacts',
                    condition: {
                        intersects: [{ fact: 'share', field: 'views' }, { fact: 'orgAncestors' }],
                    },
                },
            ],
            [
                `${at}/allow/5`,
                {
                    name: 'setTwice',
                    condition: { intersects: [{ fact: 'orgAncestors' }, { fact: 'orgAncestors' }] },
                },
            ],
            [
                `${at}/allow/6`,
                {
                    name: 'recordTwice',
                    condition: {
                        eq: [
                            { fact: 'share', field: 'expiresAt' },
                            { fact: 'share', field: 'expiresAt' },
                        ],
                    },
                },
            ],
            // A second delegation to the same view lists its widened leaves once
            [
                `${at}/allow/7`,
                {
                    name: 'inFolderAgain',
                    condition: { visible: { view: 'folder.envelope', via: ['folderId'] } },
                },
            ],
            [
                '/resources/folder/views/envelope/allow/2',
                {
                    name: 'tagged',
                    condition: { intersects: [{ fact: 'orgAncestors' }, { fact: 'orgAncestors' }] },
                },
            ],
        ] as const) {
            document = setAt(document, pointer, value);
        }
        const description = describeCompiled(analyze(document as never, {}));
        const envelope = description.resources.document?.views.envelope;
        expect(envelope?.allow.slice(4).map(rule => rule.scope)).to.deep.equal([
            {
                exact: false,
                widened: [{ path: `${at}/allow/4/condition`, reason: 'two-row-facts' }],
            },
            {
                exact: false,
                widened: [{ path: `${at}/allow/5/condition`, reason: 'two-row-facts' }],
            },
            { exact: true, widened: [] },
            { exact: true, widened: [] },
        ]);
        // The folder's leaf comes in with the first delegation to it, before the document's later rules
        expect(envelope?.scope.user.widened).to.deep.equal([
            {
                path: '/resources/folder/views/envelope/allow/2/condition',
                reason: 'two-row-facts',
            },
            { path: `${at}/allow/4/condition`, reason: 'two-row-facts' },
            { path: `${at}/allow/5/condition`, reason: 'two-row-facts' },
        ]);
    });
});
