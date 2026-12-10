import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { analyze } from '#internal/lib/analyze.js';
import { describeCompiled } from '#internal/lib/describe.js';
import { domainDocument } from '#test/helpers/domain.js';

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
            { tier: 4, kind: 'row', name: 'orgAncestors', key: ['orgId'], readByDeny: false },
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
                },
            ],
            deny: [
                { name: 'malware', tier: 0, columns: ['malware'], copySafe: false, code: false },
            ],
            near: [
                {
                    name: 'documentBody',
                    tier: 1,
                    columns: ['documentId'],
                    copySafe: true,
                    code: false,
                },
            ],
        });
        expect(
            description.resources.document?.views.envelope?.near.map(rule => rule.name)
        ).to.deep.equal(['author', 'member', 'orgMember']);
        expect(
            description.resources.document?.views.body?.near.map(rule => rule.name)
        ).to.deep.equal(['author', 'member']);
    });
});
